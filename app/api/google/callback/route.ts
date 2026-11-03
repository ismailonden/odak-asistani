import { config } from "@/lib/config";
import { db, getUserById, must } from "@/lib/db";
import { exchangeCode, verify } from "@/lib/google";
import { sendMessage } from "@/lib/telegram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const page = (msg: string, status = 200) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0;text-align:center;padding:16px">
<div><h2>${msg}</h2><p><a href="/panel">Panele dön</a> veya Telegram'a geç.</p></div></body>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );

export async function GET(req: Request) {
  await config(); // kurulum sayfasında kaydedilen Google bilgilerini yükler
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const [userId, sig] = (url.searchParams.get("state") ?? "").split(".");
  if (!code || !userId || !sig || !verify(userId, sig)) return page("Bağlantı doğrulanamadı", 400);

  const tokens = await exchangeCode(code);
  if (!tokens.refresh_token) return page("Google yenileme anahtarı vermedi, bağlantıyı tekrar dene.", 400);

  must(await db().from("users").update({ google_refresh_token: tokens.refresh_token }).eq("id", userId));
  const user = await getUserById(userId);
  await sendMessage(user.telegram_chat_id, "✅ Google Takvim bağlandı. Artık toplantılarının etrafına plan yaparım.");
  return page("✅ Google Takvim bağlandı");
}
