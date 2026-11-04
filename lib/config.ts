import { db } from "./db";
import { env } from "./env";

/**
 * Gizli anahtarlar veritabanında üretilir (app_config tablosu), kimse elle girmez.
 * pg_cron da aynı tablodan okuyarak /api/tick'e kimlik doğrular.
 */
type Config = {
  tick_secret: string;
  webhook_secret: string;
  webhook_url?: string;
  telegram_token?: string;
  bot_username?: string;
  google_client_id?: string;
  google_client_secret?: string;
  gemini_key?: string;
  gemini_model?: string;
};
let cache: Config | null = null;

export async function config(): Promise<Config> {
  if (cache) return cache;
  const { data, error } = await db().from("app_config").select("key,value");
  if (error) throw new Error(`app_config: ${error.message}`);
  const map = Object.fromEntries((data ?? []).map((r: { key: string; value: string }) => [r.key, r.value]));
  if (!map.tick_secret || !map.webhook_secret) throw new Error("app_config eksik: schema.sql çalıştırıldı mı?");
  cache = map as Config;
  hydrateEnv(cache);
  return cache;
}

/** Kurulum sayfasında kaydedilen Google bilgilerini, kodun geri kalanı için ortam değişkenlerine yükler. */
function hydrateEnv(cfg: Config) {
  if (cfg.google_client_id && !process.env.GOOGLE_CLIENT_ID) process.env.GOOGLE_CLIENT_ID = cfg.google_client_id;
  if (cfg.google_client_secret && !process.env.GOOGLE_CLIENT_SECRET) process.env.GOOGLE_CLIENT_SECRET = cfg.google_client_secret;
}

/** Google OAuth istemci bilgilerini kaydeder (kurulum sayfasından). */
export async function saveGoogle(id: string, secret: string): Promise<{ ok: boolean; message: string }> {
  const cfg = await config();
  if (cfg.google_client_id) return { ok: false, message: "Google zaten yapılandırılmış." };
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) return { ok: false, message: "İstemci kimliği ...apps.googleusercontent.com ile bitmeli." };
  if (secret.length < 10) return { ok: false, message: "İstemci gizli anahtarı eksik görünüyor." };
  await db().from("app_config").upsert([
    { key: "google_client_id", value: id },
    { key: "google_client_secret", value: secret },
  ]);
  cfg.google_client_id = id;
  cfg.google_client_secret = secret;
  hydrateEnv(cfg);
  return { ok: true, message: "Google Takvim yapılandırıldı." };
}

/** Bot token'ı: önce kurulum sayfasında kaydedilen, yoksa ortam değişkeni */
export async function botToken(): Promise<string | null> {
  if (process.env.TELEGRAM_BOT_TOKEN) return process.env.TELEGRAM_BOT_TOKEN;
  const cfg = await config();
  return cfg.telegram_token ?? null;
}

/** Kurulum sayfasından gelen token'ı doğrular ve kaydeder (yalnızca ilk kez). */
export async function saveBotToken(token: string): Promise<{ ok: boolean; message: string; username?: string }> {
  const cfg = await config();
  if (cfg.telegram_token || process.env.TELEGRAM_BOT_TOKEN) return { ok: false, message: "Bot zaten bağlı." };
  if (!/^\d+:[\w-]{30,}$/.test(token)) return { ok: false, message: "Bu bir BotFather token'ına benzemiyor." };
  const me = (await (await fetch(`https://api.telegram.org/bot${token}/getMe`)).json()) as {
    ok: boolean;
    result?: { username: string };
  };
  if (!me.ok || !me.result) return { ok: false, message: "Telegram bu token'ı kabul etmedi." };
  await db().from("app_config").upsert([
    { key: "telegram_token", value: token },
    { key: "bot_username", value: me.result.username },
  ]);
  cfg.telegram_token = token;
  cfg.bot_username = me.result.username;
  const hook = await ensureWebhook(true);
  return { ok: true, message: hook, username: me.result.username };
}

/** Telegram webhook'unu bu deploy'un adresine kurar (gerekirse). */
export async function ensureWebhook(force = false): Promise<string> {
  const token = await botToken();
  if (!token) return "bot token'ı yok";
  const cfg = await config();
  const url = `${env.appUrl}/api/telegram`;
  if (!force && cfg.webhook_url === url) return "zaten kurulu";
  const res = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url, secret_token: cfg.webhook_secret, allowed_updates: ["message", "callback_query"] }),
  });
  const data = (await res.json()) as { ok: boolean; description?: string };
  if (!data.ok) return `Telegram hatası: ${data.description}`;
  await db().from("app_config").upsert({ key: "webhook_url", value: url });
  cfg.webhook_url = url;
  return "kuruldu";
}
