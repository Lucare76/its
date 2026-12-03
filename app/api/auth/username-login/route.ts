import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { checkRateLimit, RATE_LIMIT_DEFAULTS } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

/**
 * Login con username, interamente lato server.
 *
 * Prima il browser chiedeva a /api/auth/resolve-login l'email di uno username
 * e poi faceva il login: chiunque poteva ricavare l'email di ogni utente e
 * capire quali username esistono. Qui username e password arrivano insieme,
 * l'email resta sul server e ogni errore ha lo stesso messaggio.
 * Il login con email resta nel browser (chi la scrive la conosce già).
 */

const GENERIC_ERROR = "Credenziali non valide.";
const USERNAME_PATTERN = /^[a-z0-9._-]{2,64}$/;

function env(name: string) {
  return process.env[name]?.trim().replace(/^["']|["']$/g, "") || null;
}

function clientIp(request: NextRequest) {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

function invalid(status = 401) {
  return NextResponse.json({ error: GENERIC_ERROR }, { status });
}

export async function POST(request: NextRequest) {
  const supabaseUrl = env("NEXT_PUBLIC_SUPABASE_URL");
  const anonKey = env("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  const serviceRoleKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return NextResponse.json({ error: "Configurazione server mancante." }, { status: 500 });
  }

  const body = (await request.json().catch(() => null)) as { username?: unknown; password?: unknown } | null;
  const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!username || !password || password.length > 512) return invalid(400);
  if (username.includes("@")) {
    return NextResponse.json({ error: "Per accedere con l'email usa il campo email." }, { status: 400 });
  }

  const byIp = await checkRateLimit("username_login_ip", clientIp(request), RATE_LIMIT_DEFAULTS.usernameLoginByIp);
  const byUser = await checkRateLimit("username_login_user", username, RATE_LIMIT_DEFAULTS.usernameLogin);
  if (!byIp.allowed || !byUser.allowed) {
    return NextResponse.json({ error: "Troppi tentativi. Riprova tra qualche minuto." }, { status: 429 });
  }

  if (!USERNAME_PATTERN.test(username)) return invalid();

  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const membership = await admin
    .from("memberships")
    .select("user_id")
    .eq("username", username)
    .limit(2);
  // Username assente, ambiguo (più tenant) o errore: stesso messaggio generico.
  const rows = (membership.data ?? []) as Array<{ user_id: string | null }>;
  const userIds = Array.from(new Set(rows.map((row) => row.user_id).filter((id): id is string => Boolean(id))));
  if (membership.error || userIds.length !== 1) return invalid();

  const user = await admin.auth.admin.getUserById(userIds[0]!);
  const email = user.data.user?.email?.trim().toLowerCase();
  if (user.error || !email) return invalid();

  const auth = createClient(supabaseUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const signIn = await auth.auth.signInWithPassword({ email, password });
  const session = signIn.data.session;
  if (signIn.error || !session) return invalid();

  return NextResponse.json({
    ok: true,
    access_token: session.access_token,
    refresh_token: session.refresh_token,
  });
}
