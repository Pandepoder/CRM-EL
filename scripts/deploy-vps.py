import vps_ssh
import sys
import time
import os

if sys.stdout.encoding != 'utf-8':
    try:
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stderr.reconfigure(encoding='utf-8')
    except Exception:
        pass

def run_remote_command(client, command, step_name):
    print(f"\n=======================================================")
    print(f"▶ {step_name}")
    print(f"=======================================================")
    print(f"$ {command}")
    
    stdin, stdout, stderr = client.exec_command(command, get_pty=True)
    
    output_lines = []
    while True:
        line = stdout.readline()
        if not line:
            break
        print(line, end="")
        output_lines.append(line)
        
    exit_status = stdout.channel.recv_exit_status()
    if exit_status != 0:
        print(f"\n[ERROR] Command failed with exit code: {exit_status}", file=sys.stderr)
        return False, "".join(output_lines)
    
    print(f"[OK] {step_name} completado con éxito.")
    return True, "".join(output_lines)

# VPS_SSH_PASSWORD no se lista aqui: vps_ssh acepta llave (VPS_SSH_KEY_FILE) o
# contrasena, y valida esa eleccion al conectar.
# PROD_DOMAIN y PROD_ADMIN_EMAIL son obligatorias: antes el dominio y la cuenta
# administradora estaban escritos aqui, asi que apuntar VPS_HOST a otro servidor
# igualmente le configuraba el dominio y el admin del sitio de produccion actual.
REQUIRED_ENV_VARS = [
    "PROD_DOMAIN",
    "PROD_ADMIN_EMAIL",
    "PROD_POSTGRES_PASSWORD",
    "PROD_SESSION_SECRET",
    "PROD_DATABASE_ENCRYPTION_KEY",
    "PROD_ADMIN_PASSWORD",
]

def deploy():
    missing = [name for name in REQUIRED_ENV_VARS if not os.environ.get(name)]
    if missing:
        print(f"[ERROR] Missing required environment variables: {', '.join(missing)}", file=sys.stderr)
        sys.exit(1)

    host, user, _ = vps_ssh.target_or_exit()

    print(f"Conectando a {user}@{host}...")
    
    try:
        client = vps_ssh.connect_or_exit(timeout=15)
        print("[OK] Conexión SSH establecida con el servidor VPS.")
    except Exception as e:
        print(f"Error al conectar por SSH: {e}", file=sys.stderr)
        sys.exit(1)

    # 1. Actualizar repositorios e instalar paquetes base
    # ufw aparecia en este comentario desde el principio, pero el apt-get real
    # nunca lo instalaba: el servidor llevaba todo este tiempo sin firewall.
    cmd_packages = """
    export DEBIAN_FRONTEND=noninteractive
    apt-get update && apt-get install -y git curl ca-certificates gnupg lsb-release ufw fail2ban unattended-upgrades
    """
    ok, _ = run_remote_command(client, cmd_packages, "1. Actualización e Instalación de Paquetes Base")
    if not ok:
        sys.exit(1)

    # 1b. Firewall, baneo de fuerza bruta y parches automaticos.
    #
    # El "ufw allow 22" va antes del "enable" a proposito: al reves, el propio
    # despliegue se corta la sesion SSH desde la que se esta ejecutando.
    #
    # Aviso importante: ufw NO cubre los puertos que publica Docker. Docker
    # escribe sus reglas en la cadena DOCKER-USER, que se evalua antes que las
    # de ufw, asi que un contenedor con "ports: 5432:5432" queda expuesto por
    # mucho ufw que haya. Por eso la base se ata a 127.0.0.1 en docker-compose.yml
    # y no se confia en el firewall para eso.
    cmd_firewall = """
    export DEBIAN_FRONTEND=noninteractive
    ufw --force reset >/dev/null 2>&1 || true
    ufw default deny incoming
    ufw default allow outgoing
    ufw allow 22/tcp
    ufw allow 80/tcp
    ufw allow 443/tcp
    ufw --force enable
    ufw status verbose
    systemctl enable --now fail2ban
    fail2ban-client status sshd || true
    """
    ok, _ = run_remote_command(client, cmd_firewall, "1b. Firewall (ufw), fail2ban y parches automáticos")
    if not ok:
        sys.exit(1)

    # 2. Instalar Docker y Docker Compose si no están instalados
    cmd_docker = """
    if ! command -v docker &> /dev/null; then
        echo "Instalando Docker Engine..."
        curl -fsSL https://get.docker.com -o get-docker.sh
        sh get-docker.sh
        rm get-docker.sh
    else
        echo "Docker ya se encuentra instalado."
    fi
    docker --version
    docker compose version
    """
    ok, _ = run_remote_command(client, cmd_docker, "2. Verificación e Instalación de Docker")
    if not ok:
        sys.exit(1)

    # 3. Clonar o actualizar el repositorio en /opt/crm-el
    cmd_git = """
    mkdir -p /opt
    if [ ! -d "/opt/crm-el/.git" ]; then
        echo "Clonando repositorio oficial..."
        git clone https://github.com/Pandepoder/CRM-EL.git /opt/crm-el
    else
        echo "Actualizando repositorio..."
        cd /opt/crm-el
        git fetch origin
        git reset --hard origin/main
    fi
    cd /opt/crm-el
    git log -1 --oneline
    """
    ok, _ = run_remote_command(client, cmd_git, "3. Sincronización del Código Fuente desde GitHub")
    if not ok:
        sys.exit(1)

    # 4. Configurar variables de entorno .env en el servidor
    pg_password = os.environ["PROD_POSTGRES_PASSWORD"]
    session_secret = os.environ["PROD_SESSION_SECRET"]
    encryption_key = os.environ["PROD_DATABASE_ENCRYPTION_KEY"]
    admin_password = os.environ["PROD_ADMIN_PASSWORD"]
    dominio = os.environ["PROD_DOMAIN"]
    admin_email = os.environ["PROD_ADMIN_EMAIL"]

    # Solo en la primera instalación: si ya hay un .env no se toca. Reescribirlo borraba las variables
    # que se agregaron después a mano (WhatsApp, IA, YouTube…).
    cmd_env = f"""
    if [ -f /opt/crm-el/.env ]; then
      echo ".env ya existe: no se reescribe."
      exit 0
    fi
    cat << 'EOF' > /opt/crm-el/.env
DATABASE_URL=postgres://tonala:{pg_password}@db:5432/tonala_os
POSTGRES_HOST=db
POSTGRES_PORT=5432
POSTGRES_DB=tonala_os
POSTGRES_USER=tonala
POSTGRES_PASSWORD={pg_password}

SESSION_SECRET={session_secret}
DATABASE_ENCRYPTION_KEY={encryption_key}
ALLOW_PUBLIC_REGISTRATION=false

ADMIN_EMAIL={admin_email}
ADMIN_PASSWORD={admin_password}

DOMAIN={dominio}
NEXT_PUBLIC_APP_NAME="Tonala OS - CRM Territorial"
NEXT_PUBLIC_APP_ENV=production
NODE_ENV=production
EOF
    chmod 600 /opt/crm-el/.env
    echo ".env configurado correctamente."
    """
    ok, _ = run_remote_command(client, cmd_env, "4. Configuración de Variables de Entorno de Producción")
    if not ok:
        sys.exit(1)

    # 5. Configurar Caddyfile para soportar dominio + IP directa
    # String plano y sustitucion explicita: el Caddyfile usa {remote_host}, {scheme}
    # y llaves de bloque, asi que una f-string obligaria a duplicar todas.
    cmd_caddy = """
    cat << 'EOF' > /opt/crm-el/Caddyfile
__DOMINIO__, www.__DOMINIO__ {
    encode zstd gzip
    reverse_proxy web:3000 {
        header_up X-Real-IP {remote_host}
        header_up X-Forwarded-For {remote_host}
        header_up X-Forwarded-Proto {scheme}
    }
}

:80 {
    encode zstd gzip
    reverse_proxy web:3000 {
        header_up X-Real-IP {remote_host}
        header_up X-Forwarded-For {remote_host}
        header_up X-Forwarded-Proto {scheme}
    }
}
EOF
    echo "Caddyfile configurado para __DOMINIO__ e IP directa."
    """
    cmd_caddy = cmd_caddy.replace("__DOMINIO__", dominio)
    ok, _ = run_remote_command(client, cmd_caddy, "5. Configuración de Proxy Inverso y SSL Automático")
    if not ok:
        sys.exit(1)

    # 6. Compilar y levantar contenedores Docker
    cmd_build = """
    cd /opt/crm-el
    docker compose down --remove-orphans || true
    docker compose up -d --build
    docker compose ps
    """
    ok, _ = run_remote_command(client, cmd_build, "6. Construcción y Despliegue de Contenedores Docker")
    if not ok:
        sys.exit(1)

    # 7. Esperar a que PostgreSQL y el contenedor Web estén listos
    print("\nEsperando inicialización de los servicios en Docker...")
    time.sleep(10)

    # 8. Ejecutar migraciones. Nunca `db:clean` aquí: con datos reales vaciaría el padrón. La imagen
    # web no trae las herramientas de base de datos: las migraciones van en el contenedor migrate.
    cmd_db = """
    cd /opt/crm-el
    echo "Ejecutando migraciones de base de datos..."
    docker compose run --rm migrate pnpm db:migrate
    """
    ok, _ = run_remote_command(client, cmd_db, "7. Ejecución de Migraciones")
    if not ok:
        sys.exit(1)

    # 9. Verificación de Salud (Healthcheck)
    cmd_check = """
    echo "Probando API Healthcheck localmente en el servidor..."
    curl -I -s http://localhost:3000/api/health
    echo ""
    curl -s http://localhost:3000/api/health
    echo ""
    """
    ok, _ = run_remote_command(client, cmd_check, "8. Verificación de Salud de la Aplicación")
    if not ok:
        sys.exit(1)

    print("\n=======================================================")
    print("🎉 ¡DESPLIEGUE EN PRODUCCIÓN FINALIZADO CON ÉXITO! 🎉")
    print("=======================================================")
    print(f"🌐 URL por Dominio: https://{dominio} (apunta el registro DNS A a {host})")
    print(f"🌐 URL por IP Directa: http://{host}")
    print(f"👤 Usuario Administrador: {admin_email}")
    print(f"🔑 Contraseña Administrador: (configurada via PROD_ADMIN_PASSWORD)")
    print("=======================================================")

    client.close()

if __name__ == "__main__":
    deploy()
