import crypto from "node:crypto";
import { env } from "./env";

/** Basit imzalı jeton: base64url(JSON).imza — şifre gerekmez, giriş linki bottan gelir. */
function sig(body: string) {
  return crypto.createHmac("sha256", env.appSecret).update(body).digest("base64url");
}

export function makeToken(userId: string, minutes: number, kind: "login" | "session"): string {
  const body = Buffer.from(JSON.stringify({ u: userId, k: kind, e: Date.now() + minutes * 60_000 })).toString("base64url");
  return `${body}.${sig(body)}`;
}

export function readToken(token: string | undefined | null, kind: "login" | "session"): string | null {
  if (!token) return null;
  const [body, s] = token.split(".");
  if (!body || !s) return null;
  const expected = sig(body);
  if (s.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString()) as { u: string; k: string; e: number };
    if (data.k !== kind || data.e < Date.now()) return null;
    return data.u;
  } catch {
    return null;
  }
}

export const SESSION_COOKIE = "odak_oturum";

export function sessionUser(req: Request): string | null {
  const cookie = req.headers.get("cookie") ?? "";
  const m = cookie.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
  return readToken(m ? decodeURIComponent(m[1]) : null, "session");
}
