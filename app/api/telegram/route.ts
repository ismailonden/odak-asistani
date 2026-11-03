import { after } from "next/server";
import { handleUpdate } from "@/lib/bot";
import { config } from "@/lib/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const { webhook_secret } = await config();
  if (req.headers.get("x-telegram-bot-api-secret-token") !== webhook_secret) {
    return new Response("unauthorized", { status: 401 });
  }
  const update = await req.json();
  // Telegram'a hemen 200 dön; Claude çağrısı gibi yavaş işler yanıttan sonra çalışsın
  after(async () => {
    try {
      await handleUpdate(update);
    } catch (e) {
      console.error("Bot hatası", e);
    }
  });
  return Response.json({ ok: true });
}
