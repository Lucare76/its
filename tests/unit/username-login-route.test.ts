import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import path from "path";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  memberships: [] as Array<{ user_id: string | null }>,
  membershipError: null as null | { message: string },
  email: "leo@example.com" as string | null,
  signInOk: true,
  signInCalls: [] as Array<{ email: string; password: string }>,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: (_url: string, key: string) => {
    if (key === "service") {
      return {
        from: () => ({
          select: () => ({
            eq: () => ({
              limit: async () => ({ data: state.memberships, error: state.membershipError }),
            }),
          }),
        }),
        auth: {
          admin: {
            getUserById: async () => ({ data: { user: state.email ? { email: state.email } : null }, error: null }),
          },
        },
      };
    }
    return {
      auth: {
        signInWithPassword: async (input: { email: string; password: string }) => {
          state.signInCalls.push(input);
          return state.signInOk
            ? { data: { session: { access_token: "at", refresh_token: "rt" } }, error: null }
            : { data: { session: null }, error: { message: "Invalid login credentials" } };
        },
      },
    };
  },
}));

import { POST } from "@/app/api/auth/username-login/route";
import { resetRateLimit } from "@/lib/server/rate-limit";

let ipCounter = 0;
function request(body: unknown, ip?: string) {
  return new NextRequest("http://localhost/api/auth/username-login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip ?? `10.0.0.${++ipCounter % 250}` },
    body: JSON.stringify(body),
  });
}

describe("POST /api/auth/username-login", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    state.memberships = [{ user_id: "u1" }];
    state.membershipError = null;
    state.email = "leo@example.com";
    state.signInOk = true;
    state.signInCalls = [];
    for (const name of ["leo", "nessuno", "doppio", "ripetuto"]) resetRateLimit("username_login_user", name);
  });

  it("restituisce la sessione e non l'email", async () => {
    const res = await POST(request({ username: " LEO ", password: "pw" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ ok: true, access_token: "at", refresh_token: "rt" });
    expect(JSON.stringify(body)).not.toContain("example.com");
    expect(state.signInCalls).toEqual([{ email: "leo@example.com", password: "pw" }]);
  });

  it("username inesistente e password sbagliata danno lo stesso messaggio", async () => {
    state.memberships = [];
    const missing = await POST(request({ username: "nessuno", password: "pw" }));
    state.memberships = [{ user_id: "u1" }];
    state.signInOk = false;
    const wrong = await POST(request({ username: "leo", password: "x" }));
    expect(missing.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(await missing.json()).toEqual(await wrong.json());
  });

  it("username ambiguo non fa login", async () => {
    state.memberships = [{ user_id: "u1" }, { user_id: "u2" }];
    const res = await POST(request({ username: "doppio", password: "pw" }));
    expect(res.status).toBe(401);
    expect(state.signInCalls).toHaveLength(0);
  });

  it("rifiuta le email (vanno nel login normale) e i campi mancanti", async () => {
    expect((await POST(request({ username: "a@b.it", password: "pw" }))).status).toBe(400);
    expect((await POST(request({ username: "leo" }))).status).toBe(400);
  });

  it("blocca dopo troppi tentativi sullo stesso username", async () => {
    state.signInOk = false;
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await POST(request({ username: "ripetuto", password: "x" }))).status;
    expect(last).toBe(429);
  });
});

describe("login page", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "..", "..", "app", "login", "page.tsx"), "utf8");
  it("non chiede più l'email dello username al server", () => {
    expect(source).not.toContain("resolve-login");
    expect(source).toContain("/api/auth/username-login");
    expect(source).toContain("setSession");
  });
});
