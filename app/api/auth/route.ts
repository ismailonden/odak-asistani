import { config } from "@/lib/config";
import { makeToken, readToken, SESSION_COOKIE } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Bottan gelen tek kullanımlık giriş linki → 30 günlük oturum çerezi
export async function GET(req: Request) {
  await config();
  const url = new URL(req.url);
  const userId = readToken(url.searchParams.get("t"), "login");
  if (!userId) {
    return new Response("Giriş linkinin süresi dolmuş. Telegram'da bota /panel yazıp yeni link alın.", {
      status: 401,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  const session = makeToken(userId, 60 * 24 * 30, "session");
  return new Response(null, {
    status: 302,
    headers: {
      location: "/panel",
      "set-cookie": `${SESSION_COOKIE}=${session}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`,
    },
  });
}
