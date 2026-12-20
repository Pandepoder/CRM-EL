"use client";

import { useState } from "react";
import Link from "next/link";
import { CheckCircle, Eye, EyeOff, KeyRound } from "lucide-react";

export default function ActivarCuentaClient({ token }: { token: string }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [mostrar, setMostrar] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exito, setExito] = useState<{ email: string; displayName: string } | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!token) {
      setError("El enlace está incompleto. Pide uno nuevo por WhatsApp.");
      return;
    }
    if (password.length < 6) {
      setError("La contraseña debe tener al menos 6 caracteres.");
      return;
    }
    if (password !== confirm) {
      setError("Las contraseñas no coinciden.");
      return;
    }

    setGuardando(true);
    try {
      const r = await fetch("/api/public/activar-cuenta", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password })
      });
      const d = (await r.json()) as { ok?: boolean; email?: string; displayName?: string; error?: string };
      if (!r.ok) {
        setError(d.error || "No se pudo activar tu cuenta.");
        return;
      }
      setExito({ email: d.email ?? "", displayName: d.displayName ?? "" });
    } finally {
      setGuardando(false);
    }
  }

  if (exito) {
    return (
      <div className="w-full max-w-md bg-white rounded-3xl border border-gray-200 p-6 sm:p-8 shadow-sm text-center space-y-4">
        <CheckCircle size={40} className="mx-auto text-emerald-600" aria-hidden="true" />
        <h1 className="text-xl font-black text-gray-900">¡Cuenta activada, {exito.displayName}!</h1>
        <p className="text-sm text-gray-600">
          Ya puedes iniciar sesión con tu correo <strong>{exito.email}</strong> y la contraseña que acabas de elegir.
        </p>
        <Link
          href="/login"
          className="w-full min-h-[48px] rounded-2xl bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-sm inline-flex items-center justify-center"
        >
          Ir a iniciar sesión
        </Link>
      </div>
    );
  }

  return (
    <div className="w-full max-w-md bg-white rounded-3xl border border-gray-200 p-6 sm:p-8 shadow-sm space-y-5">
      <div className="space-y-1">
        <div className="w-11 h-11 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center mb-2">
          <KeyRound size={22} aria-hidden="true" />
        </div>
        <h1 className="text-xl font-black text-gray-900">Activa tu cuenta</h1>
        <p className="text-xs text-gray-600">Elige una contraseña personal para entrar a Jalisco OS.</p>
      </div>

      {error && (
        <p role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-800">
          {error}
        </p>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="activar-pass" className="block text-xs font-bold text-gray-700 mb-1">
            Nueva contraseña (mínimo 6 caracteres)
          </label>
          <div className="flex gap-2">
            <input
              id="activar-pass"
              name="password"
              type={mostrar ? "text" : "password"}
              autoComplete="new-password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="flex-1 min-h-[48px] px-3 rounded-xl border border-gray-300 text-base"
            />
            <button
              type="button"
              aria-pressed={mostrar}
              aria-label={mostrar ? "Ocultar contraseña" : "Mostrar contraseña"}
              onClick={() => setMostrar((v) => !v)}
              className="min-h-[48px] min-w-[48px] rounded-xl border border-gray-300 bg-gray-50 text-gray-700 inline-flex items-center justify-center cursor-pointer"
            >
              {mostrar ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>
          </div>
        </div>

        <div>
          <label htmlFor="activar-confirm" className="block text-xs font-bold text-gray-700 mb-1">
            Repite tu contraseña
          </label>
          <input
            id="activar-confirm"
            name="confirmPassword"
            type={mostrar ? "text" : "password"}
            autoComplete="new-password"
            required
            minLength={6}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className="w-full min-h-[48px] px-3 rounded-xl border border-gray-300 text-base"
          />
        </div>

        <button
          type="submit"
          disabled={guardando}
          className="w-full min-h-[48px] rounded-2xl bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-sm cursor-pointer disabled:opacity-50"
        >
          {guardando ? "Guardando…" : "Guardar contraseña y activar"}
        </button>
      </form>
    </div>
  );
}
