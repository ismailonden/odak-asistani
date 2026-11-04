import crypto from "node:crypto";

/** scrypt ile şifre özeti: "scrypt$tuz$özet" (şifrenin kendisi hiçbir yerde saklanmaz) */
export function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16).toString("base64url");
  const hash = crypto.scryptSync(pw, salt, 32).toString("base64url");
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(pw: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const [algo, salt, hash] = stored.split("$");
  if (algo !== "scrypt" || !salt || !hash) return false;
  const got = crypto.scryptSync(pw, salt, 32);
  const want = Buffer.from(hash, "base64url");
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** Kullanıcı adı: küçük harf, 3–30 karakter, harf/rakam/._- */
export function normalizeLogin(name: string): string | null {
  const n = name.trim().toLocaleLowerCase("tr");
  return /^[\p{L}\d._-]{3,30}$/u.test(n) ? n : null;
}
