"use client";

import { useEffect, useState } from "react";

type Status = {
  bot?: boolean;
  bot_kullanici_adi?: string | null;
  google?: boolean;
  google_yonlendirme?: string;
  gemini?: boolean;
  yapay_zeka?: string;
};

const box: React.CSSProperties = { maxWidth: 560, margin: "0 auto", padding: "32px 16px", fontFamily: "system-ui", lineHeight: 1.5 };
const input: React.CSSProperties = { font: "inherit", padding: 12, borderRadius: 8, border: "1px solid #bbb", width: "100%", boxSizing: "border-box" };
const button: React.CSSProperties = { font: "inherit", padding: 12, borderRadius: 8, border: 0, background: "#2c6d65", color: "#fff" };
const section: React.CSSProperties = { borderTop: "1px solid #ddd", paddingTop: 16, marginTop: 24 };

export default function Kurulum() {
  const [status, setStatus] = useState<Status | null>(null);
  const [token, setToken] = useState("");
  const [gid, setGid] = useState("");
  const [gsecret, setGsecret] = useState("");
  const [gkey, setGkey] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () => fetch("/api/setup").then((r) => r.json()).then(setStatus).catch(() => setStatus({}));
  useEffect(() => {
    load();
  }, []);

  async function send(body: Record<string, string>) {
    setBusy(true);
    setMsg("");
    const r = await fetch("/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    setBusy(false);
    if (!j.ok) setMsg(j.message);
    else {
      setToken("");
      setGid("");
      setGsecret("");
      setGkey("");
      load();
    }
  }

  if (!status) return <main style={box}>Yükleniyor…</main>;

  return (
    <main style={box}>
      <h1>Odak Asistanı kurulumu</h1>
      {msg && <p style={{ color: "#b3261e" }}>{msg}</p>}

      <section>
        <h2>1. Telegram botu</h2>
        {status.bot ? (
          <p>
            ✅ Bot bağlı.{" "}
            {status.bot_kullanici_adi && (
              <>
                Telegram'da <a href={`https://t.me/${status.bot_kullanici_adi}`}>@{status.bot_kullanici_adi}</a> sohbetini açıp
                <b> /start</b>, panel için <b>/panel</b> yazın.
              </>
            )}
          </p>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); send({ token }); }} style={{ display: "grid", gap: 12 }}>
            <p>
              Telegram'da <b>@BotFather</b>'a <code>/newbot</code> yazıp bot oluşturun ve verdiği token'ı yapıştırın.
            </p>
            <input aria-label="Bot token'ı" value={token} onChange={(e) => setToken(e.target.value)} placeholder="123456789:AA…" autoComplete="off" style={input} />
            <button disabled={busy || !token} style={button}>{busy ? "Kontrol ediliyor…" : "Botu bağla"}</button>
          </form>
        )}
      </section>

      <section style={section}>
        <h2>2. Google Takvim (isteğe bağlı)</h2>
        {status.google ? (
          <p>✅ Google Takvim yapılandırıldı. Her kullanıcı panelden veya bota <b>/google</b> yazarak kendi takvimini bağlar.</p>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); send({ googleId: gid, googleSecret: gsecret }); }} style={{ display: "grid", gap: 12 }}>
            <p>
              Google Cloud Console'daki OAuth istemcisinin bilgilerini yapıştırın. Yetkili yönlendirme adresi şu olmalı:
            </p>
            <code style={{ background: "#f2f4f3", padding: 8, borderRadius: 6, overflowWrap: "anywhere" }}>{status.google_yonlendirme}</code>
            <input aria-label="İstemci kimliği" value={gid} onChange={(e) => setGid(e.target.value)} placeholder="…apps.googleusercontent.com" autoComplete="off" style={input} />
            <input aria-label="İstemci gizli anahtarı" value={gsecret} onChange={(e) => setGsecret(e.target.value)} placeholder="İstemci gizli anahtarı" autoComplete="off" style={input} />
            <button disabled={busy || !gid || !gsecret} style={button}>{busy ? "Kaydediliyor…" : "Google'ı kaydet"}</button>
          </form>
        )}
      </section>

      <section style={section}>
        <h2>3. Yapay zeka asistanı (Gemini, ücretsiz)</h2>
        {status.gemini ? (
          <p>✅ Asistan bağlı: {status.yapay_zeka}. Bota normal sohbet eder gibi yazabilirsiniz.</p>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); send({ geminiKey: gkey }); }} style={{ display: "grid", gap: 12 }}>
            <p>
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">aistudio.google.com/apikey</a> adresinde
              Google hesabınızla <b>Create API key</b> deyip oluşan anahtarı yapıştırın. Yeni anahtarlar <code>AQ.</code> ile, eskiler <code>AIza</code> ile başlar; ikisi de olur. Ücretsiz katmanda kart gerekmez.
            </p>
            <input aria-label="Gemini API anahtarı" value={gkey} onChange={(e) => setGkey(e.target.value)} placeholder="AQ.… ya da AIza…" autoComplete="off" style={input} />
            <button disabled={busy || !gkey} style={button}>{busy ? "Deneniyor…" : "Asistanı bağla"}</button>
          </form>
        )}
      </section>
    </main>
  );
}
