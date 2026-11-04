import { config } from "./config";
import { db } from "./db";

/**
 * Google Gemini (ücretsiz katman) istemcisi. Anahtar kurulum sayfasında girilir,
 * app_config tablosunda saklanır. Model, anahtar kaydedilirken uygun olanlar arasından seçilir.
 */

// Tercih sırası: önce takma ad (Google en güncel Flash'a yönlendirir), sonra sabit sürümler
const MODELS = ["gemini-flash-latest", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-2.5-flash"];
const BASE = "https://generativelanguage.googleapis.com/v1beta";

export type Turn = { role: "user" | "model"; text: string };

export async function geminiKey(): Promise<string | null> {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY;
  const cfg = await config();
  return cfg.gemini_key ?? null;
}

export async function aiEnabled(): Promise<boolean> {
  return Boolean(await geminiKey());
}

async function call(key: string, model: string, body: unknown, timeoutMs = 25_000) {
  const res = await fetch(`${BASE}/models/${model}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = (await res.json().catch(() => ({}))) as {
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
    error?: { message?: string; status?: string };
  };
  if (!res.ok) throw Object.assign(new Error(`Gemini ${res.status}: ${data.error?.message ?? ""}`), { status: res.status });
  const text = (data.candidates?.[0]?.content?.parts ?? [])
    .filter((p) => !p.thought)
    .map((p) => p.text ?? "")
    .join("");
  if (!text) throw new Error("Gemini boş cevap döndürdü");
  return text;
}

/** Sohbet geçmişiyle birlikte JSON cevap ister. */
export async function geminiJson(system: string, turns: Turn[], opts: { temperature?: number } = {}): Promise<string> {
  const key = await geminiKey();
  if (!key) throw new Error("Gemini anahtarı yok");
  const cfg = await config();
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: turns.map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
    generationConfig: { responseMimeType: "application/json", temperature: opts.temperature ?? 0.5 },
  };
  const models = cfg.gemini_model ? [cfg.gemini_model, ...MODELS.filter((m) => m !== cfg.gemini_model)] : MODELS;
  let last: unknown;
  for (const m of models.slice(0, 3)) {
    try {
      return await call(key, m, body);
    } catch (e) {
      last = e;
      const status = (e as { status?: number }).status;
      // Model bulunamadıysa ya da kota dolduysa sıradaki modeli dene
      if (status !== 404 && status !== 429 && status !== 400 && status !== 503) break;
    }
  }
  throw last;
}

/** Kurulum sayfasından gelen anahtarı dener, çalışan ilk modeli seçip kaydeder. */
export async function saveGeminiKey(key: string): Promise<{ ok: boolean; message: string }> {
  const cfg = await config();
  if (cfg.gemini_key) return { ok: false, message: "Yapay zeka asistanı zaten bağlı." };
  if (key.length < 20 || /\s/.test(key)) return { ok: false, message: "Bu bir Gemini API anahtarına benzemiyor." };
  const probe = {
    contents: [{ role: "user", parts: [{ text: 'Sadece {"ok":true} yaz.' }] }],
    generationConfig: { responseMimeType: "application/json" },
  };
  let model: string | null = null;
  let lastErr = "";
  for (const m of MODELS) {
    try {
      await call(key, m, probe, 20_000);
      model = m;
      break;
    } catch (e) {
      lastErr = (e as Error).message;
      const status = (e as { status?: number }).status;
      if (status === 401 || status === 403) return { ok: false, message: "Google bu anahtarı kabul etmedi. Anahtarı yeniden kopyalayın." };
    }
  }
  if (!model) return { ok: false, message: `Hiçbir Gemini modeline ulaşılamadı. (${lastErr.slice(0, 160)})` };
  await db().from("app_config").upsert([
    { key: "gemini_key", value: key },
    { key: "gemini_model", value: model },
  ]);
  cfg.gemini_key = key;
  cfg.gemini_model = model;
  return { ok: true, message: `Yapay zeka asistanı bağlandı (${model}).` };
}
