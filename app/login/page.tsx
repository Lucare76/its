"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Script from "next/script";
import { AUTH_PERSISTENCE_KEY, hasSupabaseEnv, setAuthPersistence, supabase } from "@/lib/supabase/client";
import { PasswordStrengthMeter } from "@/components/password-strength-meter";

// Turnstile protects ONLY the "Richiedi accesso" (new agency registration)
// form below — never the normal password login or magic link, which must
// keep working exactly as before for day-to-day operator/agency use.
const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

declare global {
  interface Window {
    turnstile?: {
      render: (container: HTMLElement, options: Record<string, unknown>) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

function normalizeIdentifier(value: string) {
  return value.trim().toLowerCase();
}

function clearStoredSupabaseAuth() {
  if (typeof window === "undefined") return;
  for (const storage of [window.localStorage, window.sessionStorage]) {
    for (const key of Object.keys(storage)) {
      if (/^sb-.*-auth-token$/i.test(key)) storage.removeItem(key);
    }
    storage.removeItem(AUTH_PERSISTENCE_KEY);
    storage.removeItem("__it_e2e_session");
  }
}

export default function LoginPage() {
  const defaultLoginMessage = hasSupabaseEnv
    ? "Accesso riservato. Se hai credenziali attive, puoi entrare subito."
    : "Supabase non configurato: login non disponibile.";
  const [mode, setMode] = useState<"login" | "register" | "reset">("login");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [agencyName, setAgencyName] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string>(defaultLoginMessage);
  const [turnstileScriptLoaded, setTurnstileScriptLoaded] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileWidgetId, setTurnstileWidgetId] = useState<string | null>(null);
  const turnstileContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!hasSupabaseEnv || !supabase) {
      setMessage("Supabase non configurato: login non disponibile.");
      return;
    }
    const authClient = supabase;

    void authClient.auth.getSession().then(async ({ error }) => {
      if (!error) return;
      if (!/refresh token/i.test(error.message)) return;
      await authClient.auth.signOut().catch(() => undefined);
      clearStoredSupabaseAuth();
    });

    const searchParams = new URLSearchParams(window.location.search);
    const suspended = searchParams.get("suspended");
    if (suspended === "1") {
      setMessage("Accesso sospeso per questo tenant. Contatta un admin del tenant per riattivarti.");
      return;
    }
    // Persists the post-registration feedback across a refresh: no session,
    // no sensitive data in the URL, just a plain status flag. The real
    // authenticated pending/rejected state lives in /onboarding — this is
    // only the public-page acknowledgement for someone who isn't logged in.
    if (searchParams.get("request") === "received") {
      setMessage(
        "Richiesta inviata correttamente. ITS deve approvare il tuo accesso. Riceverai una comunicazione appena la richiesta sarà esaminata."
      );
      return;
    }
    setMessage(defaultLoginMessage);
  }, [defaultLoginMessage]);

  // Loads the widget only when the register tab is active — removed again
  // (which also clears its token) when leaving that tab or unmounting, so
  // the token is never held longer than the time needed to submit.
  useEffect(() => {
    if (mode !== "register" || !turnstileScriptLoaded || !TURNSTILE_SITE_KEY) return;
    if (!turnstileContainerRef.current || !window.turnstile) return;

    const widgetId = window.turnstile.render(turnstileContainerRef.current, {
      sitekey: TURNSTILE_SITE_KEY,
      callback: (token: string) => setTurnstileToken(token),
      "expired-callback": () => setTurnstileToken(null),
      "error-callback": () => setTurnstileToken(null)
    });
    setTurnstileWidgetId(widgetId);

    return () => {
      window.turnstile?.remove(widgetId);
      setTurnstileWidgetId(null);
      setTurnstileToken(null);
    };
  }, [mode, turnstileScriptLoaded]);

  const hardRedirect = (target: string) => {
    window.location.assign(target);
  };

  const ensureSessionReady = async () => {
    if (!supabase) return false;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const [{ data: sessionData }, { data: userData }] = await Promise.all([supabase.auth.getSession(), supabase.auth.getUser()]);
      if (sessionData.session && userData.user) {
        return true;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 120));
    }
    return false;
  };

  const handleSignIn = async () => {
    if (loading) return;
    setLoading(true);
    setMessage("Caricamento...");
    const redirectTarget = new URLSearchParams(window.location.search).get("redirect") ?? "/dashboard";
    try {
      if (!hasSupabaseEnv || !supabase) {
        setMessage("Supabase non configurato: login non disponibile.");
        return;
      }
      const loginIdentifier = normalizeIdentifier(identifier);
      setAuthPersistence(rememberMe ? "local" : "session");
      if (loginIdentifier.includes("@")) {
        const { error } = await supabase.auth.signInWithPassword({ email: loginIdentifier, password });
        if (error) {
          setMessage(`Login non riuscito: ${error.message}`);
          return;
        }
      } else {
        // Username: il login avviene sul server, l'email non arriva mai al browser.
        const loginResponse = await fetch("/api/auth/username-login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: loginIdentifier, password })
        });
        const loginBody = (await loginResponse.json().catch(() => null)) as
          { access_token?: string; refresh_token?: string; error?: string } | null;
        if (!loginResponse.ok || !loginBody?.access_token || !loginBody.refresh_token) {
          setMessage(`Login non riuscito: ${loginBody?.error ?? "credenziali non valide."}`);
          return;
        }
        const { error } = await supabase.auth.setSession({
          access_token: loginBody.access_token,
          refresh_token: loginBody.refresh_token
        });
        if (error) {
          setMessage(`Login non riuscito: ${error.message}`);
          return;
        }
      }
      const sessionReady = await ensureSessionReady();
      if (!sessionReady) {
        setMessage("Login completato ma sessione client non ancora pronta. Riprova tra pochi secondi.");
        return;
      }
      hardRedirect(redirectTarget);
    } catch (error) {
      setMessage(error instanceof Error ? `Errore login: ${error.message}` : "Errore login inatteso.");
    } finally {
      setLoading(false);
    }
  };

  const handleMagicLink = async () => {
    if (loading) return;
    setLoading(true);
    setMessage("Invio link magico...");
    try {
      if (!hasSupabaseEnv || !supabase) {
        setMessage("Supabase non configurato: impossibile inviare il link.");
        return;
      }
      const emailRedirectTo = `${window.location.origin}/dashboard`;
      const { error } = await supabase.auth.signInWithOtp({
        email: normalizeIdentifier(identifier),
        options: { emailRedirectTo, shouldCreateUser: false }
      });
      if (error) {
        setMessage(`Invio link non riuscito: ${error.message}`);
        return;
      }
      setMessage(`Link inviato a ${identifier}. Apri la mail e completa l'accesso.`);
    } catch (error) {
      setMessage(error instanceof Error ? `Errore invio link: ${error.message}` : "Errore invio link inatteso.");
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async () => {
    if (loading) return;
    setLoading(true);
    setMessage("Invio link di reset...");
    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: normalizeIdentifier(identifier) })
      });
      const body = (await response.json().catch(() => null)) as { error?: string; message?: string } | null;
      if (!response.ok) {
        setMessage(body?.error ?? "Richiesta reset non riuscita.");
        return;
      }
      setMessage(body?.message ?? "Se l'account esiste, abbiamo inviato un link di reset. Controlla la casella.");
      setMode("login");
    } catch (error) {
      setMessage(error instanceof Error ? `Errore reset: ${error.message}` : "Errore reset inatteso.");
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async () => {
    if (loading) return;
    if (!TURNSTILE_SITE_KEY) {
      // Fail closed on the client too — mirrors the server, which treats a
      // missing secret as verification failure rather than bypassing it.
      setMessage("Verifica di sicurezza non disponibile. Contatta l'amministratore.");
      return;
    }
    if (!turnstileToken) {
      setMessage("Completa la verifica di sicurezza prima di inviare la richiesta.");
      return;
    }

    setLoading(true);
    setMessage("Invio richiesta accesso...");
    try {
      const response = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agency_name: agencyName,
          full_name: fullName,
          email: normalizeIdentifier(identifier),
          password,
          requested_role: "agency",
          turnstile_token: turnstileToken
        })
      });
      const body = (await response.json().catch(() => null)) as { error?: string; message?: string } | null;
      if (!response.ok) {
        setMessage(body?.error ?? "Richiesta accesso non inviata.");
        return;
      }
      setFullName("");
      setAgencyName("");
      setIdentifier("");
      setPassword("");
      setMode("login");
      // Query param (no email/password/token/user id) so the acknowledgement
      // survives a refresh without a new page — see the mount effect above.
      window.history.replaceState(null, "", "/login?request=received");
      setMessage(
        "Richiesta inviata correttamente. ITS deve approvare il tuo accesso. Riceverai una comunicazione appena la richiesta sarà esaminata."
      );
    } catch (error) {
      setMessage(error instanceof Error ? `Errore registrazione: ${error.message}` : "Errore registrazione inatteso.");
    } finally {
      // Turnstile tokens are single-use — always reset after a submit
      // attempt (success or failure) rather than trying to reuse it.
      if (turnstileWidgetId) window.turnstile?.reset(turnstileWidgetId);
      setTurnstileToken(null);
      setLoading(false);
    }
  };

  return (
    <>
      {TURNSTILE_SITE_KEY ? (
        <Script
          src="https://challenges.cloudflare.com/turnstile/v0/api.js"
          strategy="lazyOnload"
          onLoad={() => setTurnstileScriptLoaded(true)}
        />
      ) : null}
      <section className="relative min-h-screen overflow-hidden bg-slate-950 text-slate-950">
        <div className="absolute inset-0 overflow-hidden">
          <Image
            src="/mockups/auris-login-castello-icons-background.png"
            alt=""
            fill
            priority
            sizes="100vw"
            className="h-full w-full object-cover object-left"
          />
          <div className="absolute inset-y-0 right-0 w-[48%] bg-[linear-gradient(90deg,rgba(2,6,23,0),rgba(2,6,23,0.28)_36%,rgba(2,6,23,0.62)_100%)]" />
          <div className="absolute inset-x-0 bottom-0 h-28 bg-[linear-gradient(to_top,rgba(2,6,23,0.95),transparent)]" />
        </div>
        <div className="relative flex min-h-screen items-center justify-end px-5 py-8 sm:px-8 lg:px-14 2xl:px-24">
          <div className="w-full max-w-[390px] rounded-[28px] border border-white/70 bg-white p-5 shadow-2xl shadow-black/35 sm:p-7">
            <Image
              src="/brand/logo-ischia-transfer-print.png"
              alt="Ischia Transfer Service"
              width={700}
              height={254}
              priority
              className="mx-auto h-auto w-52"
            />
            <p className="mt-3 text-center text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">
              Portale AURIS
            </p>
            <div className="mt-6 text-center">
              <h1 className="text-3xl font-black text-slate-950">Accesso riservato</h1>
              <p className="mt-2 text-sm leading-6 text-slate-500">
                {mode === "login"
                  ? "Entra nella cabina operativa AURIS."
                  : mode === "register"
                    ? "Invia i dati della tua agenzia: il team verificherà la richiesta."
                    : "Ricevi un link sicuro per impostare una nuova password."}
              </p>
            </div>

            <div className="mt-7 space-y-4">
                <div className="grid grid-cols-3 gap-2 rounded-2xl bg-slate-100 p-1">
                  <button type="button" onClick={() => setMode("login")} className={mode === "login" ? "rounded-xl bg-slate-950 px-3 py-2 text-xs font-bold text-white shadow-sm" : "rounded-xl px-3 py-2 text-xs font-bold text-slate-500 hover:bg-white"}>
                    Login
                  </button>
                  <button type="button" onClick={() => setMode("register")} className={mode === "register" ? "rounded-xl bg-slate-950 px-3 py-2 text-xs font-bold text-white shadow-sm" : "rounded-xl px-3 py-2 text-xs font-bold text-slate-500 hover:bg-white"}>
                    Accesso
                  </button>
                  <button type="button" onClick={() => setMode("reset")} className={mode === "reset" ? "rounded-xl bg-slate-950 px-3 py-2 text-xs font-bold text-white shadow-sm" : "rounded-xl px-3 py-2 text-xs font-bold text-slate-500 hover:bg-white"}>
                    Reset
                  </button>
                </div>
        {mode === "register" ? (
          <>
            <label className="block text-sm">
              Nome completo
              <input className="input-saas mt-1" value={fullName} onChange={(event) => setFullName(event.target.value)} placeholder="Mario Rossi" autoCapitalize="words" />
            </label>
            <label className="block text-sm">
              Nome agenzia
              <input className="input-saas mt-1" value={agencyName} onChange={(event) => setAgencyName(event.target.value)} placeholder="Nome della tua agenzia" autoCapitalize="words" />
            </label>
            <label className="block text-sm">
              Ruolo richiesto
              <input className="input-saas mt-1" value="Agenzia" disabled />
            </label>
          </>
        ) : null}
        {mode === "register" ? (
          <div className="pt-1">
            {TURNSTILE_SITE_KEY ? (
              <div ref={turnstileContainerRef} />
            ) : (
              <p className="text-xs text-amber-600">
                Turnstile non configurato in locale (manca NEXT_PUBLIC_TURNSTILE_SITE_KEY): la registrazione resta bloccata finché non lo imposti nel tuo .env.
              </p>
            )}
          </div>
        ) : null}
        <label className="block text-sm">
          {mode === "login" ? "Email o username" : "Email"}
          <input
            data-testid="login-email"
            className="mt-1 w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm outline-none transition focus:border-teal-400 focus:bg-white"
            type={mode === "login" ? "text" : "email"}
            value={identifier}
            onChange={(event) => setIdentifier(normalizeIdentifier(event.target.value))}
            placeholder={mode === "login" ? "Inserisci email o username" : "Inserisci la tua email"}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            name="username"
            autoComplete={mode === "login" ? "username" : "email"}
            data-no-uppercase
          />
        </label>
        {mode !== "reset" ? (
          <label className="block text-sm">
            Password
            <div className="mt-1 flex rounded-2xl border border-slate-200 bg-slate-50 transition focus-within:border-teal-400 focus-within:bg-white">
              <input
                data-testid="login-password"
                className="min-w-0 flex-1 rounded-l-2xl border-0 bg-transparent px-4 py-3 text-sm outline-none"
                data-no-uppercase
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Inserisci la password"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                name="password"
                autoComplete={mode === "register" ? "new-password" : "current-password"}
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="shrink-0 rounded-r-2xl border-l border-slate-200 px-3 text-xs font-semibold text-slate-600 hover:bg-white"
                aria-label={showPassword ? "Nascondi password" : "Mostra password"}
              >
                {showPassword ? "Nascondi" : "Mostra"}
              </button>
            </div>
            {mode === "register" && <PasswordStrengthMeter password={password} />}
          </label>
        ) : null}
        {mode === "login" ? (
          <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(event) => setRememberMe(event.target.checked)}
              className="h-4 w-4 accent-violet-600"
            />
            <span>
              <span className="block font-semibold">Resta collegato</span>
              <span className="block text-xs text-slate-500">Mantieni l&apos;accesso anche dopo aver chiuso il browser.</span>
            </span>
          </label>
        ) : null}
        <button
          data-testid="login-submit"
          type="button"
          onClick={mode === "login" ? handleSignIn : mode === "register" ? handleRegister : handleResetPassword}
          disabled={loading || (mode === "register" && (!TURNSTILE_SITE_KEY || !turnstileToken))}
          className="w-full rounded-2xl bg-orange-500 px-4 py-3.5 text-sm font-black text-white shadow-xl shadow-orange-200 transition hover:bg-orange-400 disabled:opacity-60"
        >
          {loading
            ? "Elaborazione..."
            : mode === "login"
            ? "Accedi all'area riservata"
            : mode === "register"
            ? "Invia richiesta accesso"
            : "Invia link di reset"}
        </button>
        {mode === "login" ? (
          <button type="button" onClick={handleMagicLink} disabled={loading} className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60">
            Invia link magico via email
          </button>
        ) : null}
        {mode === "reset" ? (
          <p className="text-xs text-blue-700">Se l&apos;account esiste, riceverai un link per scegliere una nuova password. Controlla anche la cartella spam.</p>
        ) : null}
        <p data-testid="login-message" className="text-sm text-slate-600">{message}</p>
        <p className="text-xs text-slate-500">Riceverai una risposta o un link di accesso in breve tempo, quando previsto.</p>
              </div>
            </div>
          </div>
      </section>
    </>
  );
}
