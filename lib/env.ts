import crypto from "node:crypto";

function req(name: string, ...alts: string[]): string {
  for (const n of [name, ...alts]) {
    const v = process.env[n];
    if (v) return v;
  }
  throw new Error(`Eksik ortam değişkeni: ${name}`);
}

// Getter'lar sayesinde build sırasında değil, çalışma anında okunur.
export const env = {
  get appUrl() {
    const explicit = process.env.APP_URL;
    if (explicit) return explicit.replace(/\/$/, "");
    const prod = process.env.VERCEL_PROJECT_PRODUCTION_URL;
    if (prod) return `https://${prod}`;
    return "http://localhost:3000";
  },
  // OAuth "state" imzası için; servis anahtarından türetilir, ayrıca girilmez
  get appSecret() {
    return crypto.createHash("sha256").update(`odak:${this.supabaseServiceKey}`).digest("hex");
  },
  get supabaseUrl() { return req("SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"); },
  get supabaseServiceKey() { return req("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY"); },
  // İsteğe bağlı: boşsa yapay zeka hiç çağrılmaz, ücretsiz kural tabanlı ayrıştırıcı çalışır
  get anthropicKey() { return process.env.ANTHROPIC_API_KEY || ""; },
  get anthropicModel() { return process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5"; },
  get hasGoogle() { return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET); },
  get googleClientId() { return req("GOOGLE_CLIENT_ID"); },
  get googleClientSecret() { return req("GOOGLE_CLIENT_SECRET"); },
  get allowedChatIds(): number[] {
    return (process.env.ALLOWED_CHAT_IDS || "")
      .split(",").map((s) => s.trim()).filter(Boolean).map(Number);
  },
};
