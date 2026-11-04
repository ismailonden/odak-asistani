import { botToken, config, ensureWebhook, saveBotToken, saveGoogle } from "@/lib/config";
import { env } from "@/lib/env";
import { saveGeminiKey } from "@/lib/gemini";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Kurulum durumu. Gizli bilgi döndürmez.
export async function GET() {
  const status: Record<string, string | boolean | null> = { adres: env.appUrl };
  try {
    const cfg = await config();
    status.veritabani = "tamam";
    status.bot = Boolean(await botToken());
    status.bot_kullanici_adi = cfg.bot_username ?? null;
    status.webhook = status.bot ? await ensureWebhook() : "bot bekleniyor";
  } catch (e) {
    status.veritabani = `hata: ${(e as Error).message}`;
  }
  status.google = env.hasGoogle;
  status.google_yonlendirme = `${env.appUrl}/api/google/callback`;
  try {
    const cfg = await config();
    status.gemini = Boolean(cfg.gemini_key || process.env.GEMINI_API_KEY);
    status.yapay_zeka = status.gemini ? `Gemini (${cfg.gemini_model ?? "varsayılan"})` : env.anthropicKey ? "Claude (ücretli)" : "kapalı (kural tabanlı ayrıştırıcı)";
  } catch {
    status.gemini = false;
  }
  return Response.json(status);
}

// Kurulum sayfasından bot token'ını veya Google bilgilerini bir kez kaydeder.
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { token?: string; googleId?: string; googleSecret?: string; geminiKey?: string };
  const result =
    body.geminiKey !== undefined
      ? await saveGeminiKey(String(body.geminiKey).trim())
      : body.googleId !== undefined
      ? await saveGoogle(String(body.googleId).trim(), String(body.googleSecret ?? "").trim())
      : await saveBotToken(String(body.token ?? "").trim());
  return Response.json(result, { status: result.ok ? 200 : 400 });
}
