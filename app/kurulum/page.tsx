"use client";

import { useEffect, useState } from "react";

type Status = { bot?: boolean; bot_kullanici_adi?: string | null; veritabani?: string };

export default function Kurulum() {
  const [status, setStatus] = useState<Status | null>(null);
  const [token, setToken] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/setup").then((r) => r.json()).then(setStatus).catch(() => setStatus({}));
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg("");
    const r = await fetch("/api/setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    const j = await r.json();
    setBusy(false);
    if (j.ok) {
      setToken("");
      setStatus({ ...status, bot: true, bot_kullanici_adi: j.username });
    } else setMsg(j.message);
  }

  const box: React.CSSProperties = { maxWidth: 520, margin: "0 auto", padding: "32px 16px", fontFamily: "system-ui", lineHeight: 1.5 };
  if (!status) return <main style={box}>Yükleniyor…</main>;
  if (status.bot)
    return (
      <main style={box}>
        <h1>✅ Bot bağlı</h1>
        {status.bot_kullanici_adi && (
          <p>
            Telegram'da <a href={`https://t.me/${status.bot_kullanici_adi}`}>@{status.bot_kullanici_adi}</a> sohbetini açıp
            <b> /start</b> yazın.
          </p>
        )}
        <p>Huawei Sağlık uygulamasında Telegram bildirimlerinin açık olduğundan emin olun.</p>
      </main>
    );
  return (
    <main style={box}>
      <h1>Odak Asistanı kurulumu</h1>
      <p>
        Telegram'da <b>@BotFather</b>'a <code>/newbot</code> yazıp bot oluşturun. Size verdiği token'ı aşağıya
        yapıştırın. Bu işlem yalnızca bir kez yapılır.
      </p>
      <form onSubmit={save} style={{ display: "grid", gap: 12 }}>
        <label htmlFor="token">Bot token'ı</label>
        <input
          id="token"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="123456789:AA…"
          autoComplete="off"
          style={{ font: "inherit", padding: 12, borderRadius: 8, border: "1px solid #bbb" }}
        />
        <button disabled={busy || !token} style={{ font: "inherit", padding: 12, borderRadius: 8, border: 0, background: "#2c6d65", color: "#fff" }}>
          {busy ? "Kontrol ediliyor…" : "Botu bağla"}
        </button>
        {msg && <p style={{ color: "#b3261e" }}>{msg}</p>}
      </form>
    </main>
  );
}
