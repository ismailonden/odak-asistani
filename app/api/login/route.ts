import { config } from "@/lib/config";
import { db, must } from "@/lib/db";
import { hashPassword, normalizeLogin, verifyPassword } from "@/lib/password";
import { makeToken, SESSION_COOKIE } from "@/lib/session";
import type { User } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_AGE = 60 * 60 * 24 * 30;
const json = (data: unknown, status = 200, cookie?: string) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...(cookie ? { "set-cookie": cookie } : {}) },
  });
const sessionCookie = (userId: string) =>
  `${SESSION_COOKIE}=${makeToken(userId, MAX_AGE / 60, "session")}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${MAX_AGE}`;

/**
 * Web'den yeni hesap yalnızca sistemde hiç kullanıcı yokken açılabilir (ilk kurulum).
 * Bot hesabı varsa ikinci, ayrı bir hesap açılmasın; aynı hesaba şifre belirlenir.
 */
async function signupOpen(): Promise<boolean> {
  const rows = must(await db().from("users").select("id").limit(1)) as { id: string }[];
  return rows.length === 0;
}

export async function GET() {
  await config();
  return json({ signupOpen: await signupOpen() });
}

export async function POST(req: Request) {
  await config();
  const b = (await req.json().catch(() => ({}))) as { mode?: string; name?: string; password?: string };
  const name = normalizeLogin(String(b.name ?? ""));
  const password = String(b.password ?? "");
  if (!name) return json({ error: "Kullanıcı adı 3–30 karakter olmalı; harf, rakam, nokta, tire kullanılabilir." }, 400);
  if (password.length < 6 || password.length > 200) return json({ error: "Şifre en az 6 karakter olmalı." }, 400);

  if (b.mode === "signup") {
    if (!(await signupOpen())) {
      return json({ error: "Yeni hesap açma kapalı. Hesabın varsa giriş yap; yoksa Telegram'da bota /panel yazıp panelden şifre belirle." }, 403);
    }
    const taken = must(await db().from("users").select("id").eq("login_name", name).maybeSingle());
    if (taken) return json({ error: "Bu kullanıcı adı alınmış." }, 409);
    const user = must(
      await db().from("users").insert({ login_name: name, password_hash: hashPassword(password) }).select("id").single(),
    ) as { id: string };
    return json({ ok: true }, 200, sessionCookie(user.id));
  }

  const user = must(
    await db().from("users").select("id,password_hash,password_setup_until").eq("login_name", name).maybeSingle(),
  ) as (Pick<User, "id" | "password_hash"> & { password_setup_until: string | null }) | null;

  // İlk giriş: şifresi henüz olmayan hesapta, kurulum süresi içindeyse yazılan şifre kalıcı şifre olur
  if (user && !user.password_hash && user.password_setup_until && Date.parse(user.password_setup_until) > Date.now()) {
    must(await db().from("users").update({ password_hash: hashPassword(password), password_setup_until: null }).eq("id", user.id));
    return json({ ok: true, firstLogin: true }, 200, sessionCookie(user.id));
  }

  if (!user || !verifyPassword(password, user.password_hash)) {
    await new Promise((r) => setTimeout(r, 700)); // tahmin denemelerini yavaşlat
    return json({ error: "Kullanıcı adı ya da şifre hatalı." }, 401);
  }
  return json({ ok: true }, 200, sessionCookie(user.id));
}

/** Çıkış: oturum çerezini siler */
export async function DELETE() {
  return json({ ok: true }, 200, `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
}
