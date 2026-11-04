"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Task = {
  id: string;
  batch_id: string | null;
  title: string;
  est_minutes: number;
  priority: number;
  first_step: string | null;
  status: "proposed" | "scheduled" | "started" | "done" | "inbox" | "skipped";
  scheduled_start: string | null;
  scheduled_end: string | null;
  kind?: "calisma" | "gunluk";
};
type ChatMsg = { role: "user" | "model"; text: string; at: string };
type Settings = {
  tz: string;
  morning_time: string;
  evening_time: string;
  work_start: string;
  work_end: string;
  checkin_minutes: number;
  display_name: string;
  daily_goal_minutes: number;
  weekly_goal_minutes: number;
  exam_date: string | null;
  login_name?: string | null;
  has_password?: boolean;
  password?: string;
};
type Entry = { id: number; task_id: string | null; label: string; started_at: string };
type Timer = {
  active: Entry | null;
  today: number;
  week: number;
  byTask: { label: string; taskId: string | null; minutes: number; est: number | null }[];
  shortcutUrl: string | null;
};
type State = {
  timer: Timer;
  user: Settings;
  google: { available: boolean; connected: boolean; connectUrl: string | null };
  bot: string | null;
  ai: boolean;
  chat: ChatMsg[];
  telegram: { linked: boolean; linkUrl: string | null };
  tasks: Task[];
  inbox: Task[];
};
type Proposal = { batchId: string; label: string; placed: Task[]; unplaced: { title: string }[] };

const STATUS: Record<string, string> = { scheduled: "Planlı", started: "Çalışılıyor", done: "Bitti" };

function fmtDur(min: number) {
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m} dk`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} sa ${m % 60} dk` : `${h} sa`;
}
function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

export default function Panel() {
  const [data, setData] = useState<State | null>(null);
  const [loadedAt, setLoadedAt] = useState(Date.now());
  const [now, setNow] = useState(Date.now());
  const [needLogin, setNeedLogin] = useState(false);
  const [text, setText] = useState("");
  const [day, setDay] = useState<"auto" | "tomorrow">("auto");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [pick, setPick] = useState("");
  const [label, setLabel] = useState("");
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState("");
  const [pendingMsg, setPendingMsg] = useState("");
  const chatEnd = useRef<HTMLDivElement>(null);

  const accept = useCallback((j: State) => {
    setData(j);
    setSettings(j.user);
    setLoadedAt(Date.now());
    setNow(Date.now());
  }, []);

  const load = useCallback(async () => {
    const r = await fetch("/api/panel", { cache: "no-store" });
    if (r.status === 401) return setNeedLogin(true);
    accept((await r.json()) as State);
  }, [accept]);

  useEffect(() => {
    load();
  }, [load]);

  // Kronometre çalışırken saniye saniye güncelle
  useEffect(() => {
    if (!data?.timer.active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [data?.timer.active]);

  async function post(body: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/panel", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!r.ok) {
        setError(j.error ?? "Bir şeyler ters gitti.");
        return null;
      }
      return j;
    } finally {
      setBusy(false);
    }
  }
  function flash(m: string) {
    setToast(m);
    setTimeout(() => setToast(""), 3500);
  }

  async function plan(e?: React.FormEvent, overrideText?: string) {
    e?.preventDefault();
    const j = await post({ action: "plan", text: overrideText ?? text, day });
    if (j?.proposal) setProposal(j.proposal);
  }
  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    const text = msg.trim();
    if (!text || busy) return;
    setMsg("");
    setPendingMsg(text);
    const j = await post({ action: "chat", text });
    setPendingMsg("");
    if (j) {
      accept(j);
      setProposal(j.proposal ?? null);
    } else setMsg(text);
  }
  useEffect(() => {
    chatEnd.current?.scrollIntoView({ block: "nearest" });
  }, [data?.chat.length, pendingMsg, proposal]);

  async function commit() {
    if (!proposal) return;
    const j = await post({ action: "commit", batchId: proposal.batchId });
    if (j) {
      accept(j);
      setProposal(null);
      setText("");
      flash("Plana eklendi. Zamanı gelince saatine yazacağım.");
    }
  }
  async function discard() {
    if (!proposal) return;
    const j = await post({ action: "discard", batchId: proposal.batchId });
    if (j) accept(j);
    setProposal(null);
  }
  async function taskAction(action: "done" | "later" | "cancel", taskId: string) {
    const j = await post({ action, taskId });
    if (j) accept(j);
  }
  async function timerStart(taskId: string | null, lbl?: string) {
    const j = await post({ action: "timer_start", taskId, text: lbl });
    if (j) {
      accept(j);
      setLabel("");
    }
  }
  async function timerStop() {
    const j = await post({ action: "timer_stop" });
    if (j) {
      accept(j);
      flash("Kaydedildi. Her dakika hedefe bir adım.");
    }
  }
  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!settings) return;
    const { tz: _tz, has_password: _hp, ...rest } = settings;
    const j = await post({ action: "settings", settings: rest });
    if (j) {
      accept(j);
      setSettings({ ...j.user, password: "" });
      flash("Ayarlar kaydedildi.");
    }
  }
  async function copy() {
    if (!data?.timer.shortcutUrl) return;
    try {
      await navigator.clipboard.writeText(data.timer.shortcutUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* bağlantı elle seçilebilir */
    }
  }

  const tz = data?.user.tz ?? "Europe/Istanbul";
  const fmtTime = useMemo(() => new Intl.DateTimeFormat("tr-TR", { hour: "2-digit", minute: "2-digit", timeZone: tz }), [tz]);
  const fmtDay = useMemo(() => new Intl.DateTimeFormat("tr-TR", { weekday: "long", day: "numeric", month: "long", timeZone: tz }), [tz]);
  const dayKey = useMemo(() => new Intl.DateTimeFormat("en-CA", { timeZone: tz }), [tz]);

  const groups = useMemo(() => {
    const out = new Map<string, Task[]>();
    for (const t of data?.tasks.filter((t) => t.status !== "proposed") ?? []) {
      const k = dayKey.format(new Date(t.scheduled_start!));
      if (!out.has(k)) out.set(k, []);
      out.get(k)!.push(t);
    }
    return [...out.entries()];
  }, [data, dayKey]);

  if (needLogin) {
    return (
      <main className="wrap">
        <Style />
        <Hero name="Zeynep" examDays={null} />
        <Login onDone={() => {
          setNeedLogin(false);
          load();
        }} />
      </main>
    );
  }
  if (!data || !settings) {
    return (
      <main className="wrap">
        <Style />
        <p className="muted">Yükleniyor…</p>
      </main>
    );
  }

  const u = data.user;
  const running = data.timer.active;
  const sinceLoad = running ? (now - loadedAt) / 60000 : 0;
  const today = data.timer.today + sinceLoad;
  const week = data.timer.week + sinceLoad;
  const leftWeek = Math.max(0, u.weekly_goal_minutes - week);
  const pctDay = Math.min(100, (today / Math.max(1, u.daily_goal_minutes)) * 100);
  const pctWeek = Math.min(100, (week / Math.max(1, u.weekly_goal_minutes)) * 100);
  const examDays = u.exam_date ? Math.ceil((Date.parse(`${u.exam_date}T00:00:00`) - Date.now()) / 86_400_000) : null;
  const todayKey = dayKey.format(new Date());
  const tomorrowKey = dayKey.format(new Date(Date.now() + 86_400_000));
  const dayTitle = (k: string, sample: string) => (k === todayKey ? "Bugün" : k === tomorrowKey ? "Yarın" : fmtDay.format(new Date(sample)));
  const timerTasks = data.tasks.filter((t) => (t.status === "scheduled" || t.status === "started") && t.kind !== "gunluk");

  return (
    <main className="wrap">
      <Style />

      <div className="top">
        <Hero name={u.display_name} examDays={examDays} />

        <section className="card goals" aria-label="Hedefler">
          <div className="g">
            <span className="k">Günlük hedef</span>
            <span className="v">{fmtDur(u.daily_goal_minutes)}</span>
          </div>
          <div className="g">
            <span className="k">Bugün çalışılan</span>
            <span className="v accent">{fmtDur(today)}</span>
          </div>
          <div className="bar" role="progressbar" aria-label="Günlük ilerleme" aria-valuenow={Math.round(pctDay)} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${pctDay}%` }} />
          </div>
          <div className="g">
            <span className="k">Haftalık hedef</span>
            <span className="v">{fmtDur(u.weekly_goal_minutes)}</span>
          </div>
          <div className="g">
            <span className="k">Hedefe kalan</span>
            <span className="v">{leftWeek ? fmtDur(leftWeek) : "Tamam ✓"}</span>
          </div>
          <div className="bar week" role="progressbar" aria-label="Haftalık ilerleme" aria-valuenow={Math.round(pctWeek)} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${pctWeek}%` }} />
          </div>
          <p className="note">Bu hafta {fmtDur(week)} çalıştın · %{Math.round(pctWeek)}</p>
        </section>
      </div>

      {toast && <div className="toast" role="status">{toast}</div>}
      {error && <div className="error" role="alert">{error}</div>}

      <div className="cols">
        <div className="col">
          <section className={`card timer${running ? " on" : ""}`}>
            <div className="head">
              <h2>Kronometre</h2>
              {running && <span className="pulse" aria-hidden="true" />}
            </div>
            {running ? (
              <div className="run">
                <div>
                  <div className="big">{clock(now - Date.parse(running.started_at))}</div>
                  <div className="muted">{running.label} · başlangıç {fmtTime.format(new Date(running.started_at))}</div>
                </div>
                <button className="btn stop" onClick={timerStop} disabled={busy}>Durdur</button>
              </div>
            ) : (
              <div className="stack">
                <select aria-label="Hangi konu" value={pick} onChange={(e) => setPick(e.target.value)}>
                  <option value="">Serbest çalışma</option>
                  {timerTasks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {fmtTime.format(new Date(t.scheduled_start!))} · {t.title}
                    </option>
                  ))}
                </select>
                {!pick && (
                  <input aria-label="Ne çalışıyorsun" placeholder="Ne çalışıyorsun? (ör. Dermatoloji soru)" value={label} onChange={(e) => setLabel(e.target.value)} />
                )}
                <button className="btn go" onClick={() => timerStart(pick || null, label)} disabled={busy}>Başlat</button>
              </div>
            )}
            {data.timer.byTask.length > 0 && (
              <table className="tt">
                <thead>
                  <tr><th>Bu hafta</th><th>Tahmin</th><th>Gerçek</th></tr>
                </thead>
                <tbody>
                  {data.timer.byTask.slice(0, 8).map((t) => (
                    <tr key={`${t.taskId}-${t.label}`}>
                      <td>{t.label}</td>
                      <td>{t.est ? fmtDur(t.est) : "—"}</td>
                      <td className={t.est && t.minutes > t.est * 1.25 ? "over" : ""}>{fmtDur(t.minutes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {data.timer.shortcutUrl && (
              <details>
                <summary>iPhone: telefona iki kez dokunarak başlat / durdur</summary>
                <ol>
                  <li>Kısayollar'da yeni kısayol açın, <b>URL'nin İçeriğini Al</b> ekleyin ve aşağıdaki bağlantıyı yapıştırın.</li>
                  <li><b>Sonucu Göster</b> ekleyin, adını "Kronometre" koyun.</li>
                  <li>Ayarlar → Erişilebilirlik → Dokunma → <b>Arkaya Dokunma</b> → İki kez dokun → Kronometre.</li>
                </ol>
                <div className="row">
                  <code className="url">{data.timer.shortcutUrl}</code>
                  <button className="btn ghost" type="button" onClick={copy}>{copied ? "Kopyalandı" : "Kopyala"}</button>
                </div>
                <p className="muted small">Bu bağlantı size özel; paylaşmayın.</p>
              </details>
            )}
          </section>

          <section className="card">
            <h2>{data.ai ? "Planlama asistanı" : "Bugün ne çalışacaksın?"}</h2>
            {data.ai && (
              <div className="chat">
                <div className="log" aria-live="polite">
                  {data.chat.length === 0 && !pendingMsg && (
                    <p className="muted">Sohbet eder gibi yaz: kaçta başlayacağını, kaç saat çalışacağını, konuları ve günlük işlerini. Eksikleri sorup planı birlikte çıkaralım.</p>
                  )}
                  {data.chat.map((m, i) => (
                    <div key={i} className={`bubble ${m.role}`}>{m.text}</div>
                  ))}
                  {pendingMsg && <div className="bubble user">{pendingMsg}</div>}
                  {busy && pendingMsg && <div className="bubble model muted">Yazıyor…</div>}
                  <div ref={chatEnd} />
                </div>
              </div>
            )}
            {!proposal && data.ai ? (
              <form onSubmit={send} className="row send">
                <textarea
                  aria-label="Asistana mesaj"
                  rows={2}
                  value={msg}
                  onChange={(e) => setMsg(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !("ontouchstart" in window)) {
                      e.preventDefault();
                      send();
                    }
                  }}
                  placeholder="ör. 9'da başlarım, 6 saat çalışacağım, öğlen market var"
                />
                <button className="btn" disabled={busy || !msg.trim()}>Gönder</button>
              </form>
            ) : !proposal ? (
              <form onSubmit={plan} className="stack">
                <label htmlFor="isler" className="muted">
                  Konuları alt alta yaz. Süre ("2 saat", "45 dk") ve öncelik ("!") ekleyebilirsin.
                </label>
                <textarea
                  id="isler"
                  rows={4}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={"dermatoloji tekrar 1 saat\nfarmakoloji 100 soru 1,5 saat!\nmikrobiyoloji özet 45 dk"}
                />
                <div className="row">
                  <div className="seg" role="group" aria-label="Gün">
                    <button type="button" className={day === "auto" ? "on" : ""} onClick={() => setDay("auto")}>Bugün</button>
                    <button type="button" className={day === "tomorrow" ? "on" : ""} onClick={() => setDay("tomorrow")}>Yarın</button>
                  </div>
                  <button className="btn" disabled={busy || !text.trim()}>{busy ? "Planlanıyor…" : "Plan çıkar"}</button>
                </div>
              </form>
            ) : (
              <div className="stack">
                <p className="muted">{proposal.label} için önerim:</p>
                <ul className="list">
                  {proposal.placed.map((t) => (
                    <li key={t.id} className="item proposed">
                      <span className="tm">{fmtTime.format(new Date(t.scheduled_start!))}</span>
                      <span className="ttl">
                        {t.kind === "gunluk" && <span className="chore" aria-label="Günlük iş">🏠 </span>}
                        {t.priority === 1 && <b className="pri">!</b>}
                        {t.title}
                        <small>{fmtTime.format(new Date(t.scheduled_start!))}–{fmtTime.format(new Date(t.scheduled_end!))}</small>
                      </span>
                    </li>
                  ))}
                </ul>
                {proposal.unplaced.length > 0 && <p className="muted">Sığmayanlar: {proposal.unplaced.map((t) => t.title).join(", ")}</p>}
                <div className="row">
                  <button className="btn ghost" onClick={discard} disabled={busy}>Vazgeç</button>
                  <button className="btn" onClick={commit} disabled={busy}>{data.google.connected ? "Takvime ekle" : "Plana ekle"}</button>
                </div>
              </div>
            )}
          </section>
        </div>

        <div className="col">
          <section className="card">
            <div className="head">
              <h2>Çalışma planı</h2>
              {data.google.connected ? (
                <span className="chip ok">Takvim bağlı</span>
              ) : data.google.connectUrl ? (
                <a className="chip" href={data.google.connectUrl}>Takvimi bağla</a>
              ) : null}
            </div>
            {groups.length === 0 && <p className="muted">Önümüzdeki 7 gün için plan yok. Konu ekleyerek başla.</p>}
            {groups.map(([k, tasks]) => (
              <div key={k}>
                <h3>{dayTitle(k, tasks[0].scheduled_start!)}</h3>
                <ul className="list">
                  {tasks.map((t) => (
                    <li key={t.id} className={`item ${t.status}${t.kind === "gunluk" ? " chore-item" : ""}`}>
                      <span className="tm">{fmtTime.format(new Date(t.scheduled_start!))}</span>
                      <span className="ttl">
                        {t.kind === "gunluk" && <span className="chore" aria-label="Günlük iş">🏠 </span>}
                        {t.priority === 1 && <b className="pri">!</b>}
                        {t.title}
                        {t.first_step && t.status !== "done" && <small>İlk adım: {t.first_step}</small>}
                      </span>
                      <span className={`st s-${t.status}`}>{STATUS[t.status]}</span>
                      {t.status !== "done" && (
                        <span className="acts">
                          {running?.task_id !== t.id && t.kind !== "gunluk" && <button onClick={() => timerStart(t.id)} disabled={busy}>▶ Başlat</button>}
                          <button onClick={() => taskAction("done", t.id)} disabled={busy}>Bitti</button>
                          <button onClick={() => taskAction("later", t.id)} disabled={busy}>Sonra</button>
                          <button onClick={() => taskAction("cancel", t.id)} disabled={busy} className="danger">Sil</button>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>

          {data.inbox.length > 0 && (
            <section className="card">
              <h2>Bekleyenler</h2>
              <ul className="list">
                {data.inbox.map((t) => (
                  <li key={t.id} className="item">
                    <span className="ttl wide">{t.title}</span>
                    <span className="acts">
                      <button onClick={() => taskAction("cancel", t.id)} disabled={busy} className="danger">Sil</button>
                    </span>
                  </li>
                ))}
              </ul>
              <button
                className="btn"
                disabled={busy}
                onClick={() => {
                  const t = data.inbox.map((x) => `${x.title.replace(/\s*\(\d+\/\d+\)$/, "")} ${x.est_minutes} dk`).join("\n");
                  Promise.all(data.inbox.map((x) => post({ action: "cancel", taskId: x.id }))).then(() => plan(undefined, t));
                }}
              >
                Hepsini planla
              </button>
            </section>
          )}

          <section className="card">
            <h2>Ayarlar</h2>
            <form onSubmit={saveSettings} className="grid">
              <label>İsim<input value={settings.display_name} onChange={(e) => setSettings({ ...settings, display_name: e.target.value })} /></label>
              <label>Sınav tarihi<input type="date" value={settings.exam_date ?? ""} onChange={(e) => setSettings({ ...settings, exam_date: e.target.value || null })} /></label>
              <label>Günlük hedef (saat)<input type="number" min={0.5} max={16} step={0.5} value={settings.daily_goal_minutes / 60} onChange={(e) => setSettings({ ...settings, daily_goal_minutes: Math.round(Number(e.target.value) * 60) })} /></label>
              <label>Haftalık hedef (saat)<input type="number" min={1} max={100} step={1} value={settings.weekly_goal_minutes / 60} onChange={(e) => setSettings({ ...settings, weekly_goal_minutes: Math.round(Number(e.target.value) * 60) })} /></label>
              <label>Çalışma başı<input type="time" value={settings.work_start} onChange={(e) => setSettings({ ...settings, work_start: e.target.value })} /></label>
              <label>Çalışma sonu<input type="time" value={settings.work_end} onChange={(e) => setSettings({ ...settings, work_end: e.target.value })} /></label>
              <label>Sabah planı<input type="time" value={settings.morning_time} onChange={(e) => setSettings({ ...settings, morning_time: e.target.value })} /></label>
              <label>Akşam özeti<input type="time" value={settings.evening_time} onChange={(e) => setSettings({ ...settings, evening_time: e.target.value })} /></label>
              <label>Saate mesaj aralığı (dk)<input type="number" min={10} max={90} value={settings.checkin_minutes} onChange={(e) => setSettings({ ...settings, checkin_minutes: Number(e.target.value) })} /></label>
              <fieldset className="web">
                <legend>Web girişi {u.has_password ? "✓" : ""}</legend>
                <label>Kullanıcı adı<input autoComplete="username" value={settings.login_name ?? ""} onChange={(e) => setSettings({ ...settings, login_name: e.target.value })} placeholder="ör. zeynep" /></label>
                <label>{u.has_password ? "Yeni şifre" : "Şifre belirle"}<input type="password" autoComplete="new-password" value={settings.password ?? ""} onChange={(e) => setSettings({ ...settings, password: e.target.value })} placeholder="en az 6 karakter" /></label>
                <p className="muted small">Bununla panele Telegram'a gerek kalmadan, herhangi bir cihazdan https://odak-asistani.vercel.app/panel adresinden girersin.</p>
              </fieldset>
              <button className="btn" disabled={busy}>Kaydet</button>
            </form>
            <div className="row foot">
              {data.telegram.linked ? (
                <span className="chip ok">Telegram bağlı</span>
              ) : data.telegram.linkUrl ? (
                <a className="btn ghost" href={data.telegram.linkUrl} target="_blank" rel="noreferrer">Telegram'ı bağla</a>
              ) : (
                <span className="muted small">Telegram botu henüz kurulmadı.</span>
              )}
              <button className="btn ghost" type="button" onClick={async () => {
                await fetch("/api/login", { method: "DELETE" });
                location.reload();
              }}>Çıkış yap</button>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [signupOpen, setSignupOpen] = useState(false);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    fetch("/api/login").then((r) => r.json()).then((j) => setSignupOpen(Boolean(j.signupOpen))).catch(() => {});
  }, []);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    const r = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode, name, password }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (r.ok) onDone();
    else setErr(j.error ?? "Giriş yapılamadı.");
  }
  return (
    <section className="card login">
      <h2>{mode === "login" ? "Panele giriş" : "Hesap oluştur"}</h2>
      <form onSubmit={submit} className="stack">
        <label className="lbl">Kullanıcı adı<input autoComplete="username" value={name} onChange={(e) => setName(e.target.value)} placeholder="ör. zeynep" /></label>
        <label className="lbl">Şifre<input type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {err && <p className="error" role="alert">{err}</p>}
        <button className="btn" disabled={busy || !name || !password}>{busy ? "Bekle…" : mode === "login" ? "Giriş yap" : "Hesabı oluştur"}</button>
      </form>
      {signupOpen && (
        <p className="muted small">
          {mode === "login" ? "Henüz hesap yok mu? " : "Hesabın var mı? "}
          <button type="button" className="link" onClick={() => setMode(mode === "login" ? "signup" : "login")}>
            {mode === "login" ? "Hesap oluştur" : "Giriş yap"}
          </button>
        </p>
      )}
      <p className="muted small">
        Şifren yoksa: Telegram'da bota <b>/panel</b> yaz, gelen linkle gir ve Ayarlar → Web girişi bölümünden kullanıcı adı ve şifre belirle.
      </p>
    </section>
  );
}

function Hero({ name, examDays }: { name: string; examDays: number | null }) {
  return (
    <header className="hero">
      {/* Deri kesiti: stratum korneum, epidermis, dermis papillaları, hipodermis */}
      <svg className="skin" viewBox="0 0 400 64" preserveAspectRatio="none" aria-hidden="true">
        <rect x="0" y="0" width="400" height="64" fill="var(--hypo)" />
        <path d="M0 30 C 25 48, 45 48, 70 32 S 120 14, 145 32 S 195 50, 220 32 S 270 14, 295 32 S 345 50, 370 32 S 395 22, 400 26 L400 52 L0 52 Z" fill="var(--dermis)" />
        <path d="M0 18 C 25 36, 45 36, 70 20 S 120 2, 145 20 S 195 38, 220 20 S 270 2, 295 20 S 345 38, 370 20 S 395 10, 400 14 L400 0 L0 0 Z" fill="var(--epi)" />
        <rect x="0" y="0" width="400" height="4" fill="var(--corneum)" />
      </svg>
      <div className="hero-text">
        <span className="chip derm">Hedef: Dermatoloji</span>
        <h1>Hadi {name || "Zeynep"}, TUS'u başaracaksın!</h1>
        <p className="muted">
          {examDays !== null && examDays >= 0 ? `Sınava ${examDays} gün var. Bugün bir adım daha.` : "Her çalışılan dakika hedefe bir adım."}
        </p>
      </div>
    </header>
  );
}

function Style() {
  return (
    <style>{`
@import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght,SOFT@9..144,500..700,100&family=Figtree:wght@400;600;700&display=swap');
/* Krem ve ten tonları: deri katmanlarından türetilmiş palet */
:root{--bg:#f7ede4;--surface:#fffaf5;--sunken:#f4e7dc;--ink:#3b2620;--muted:#86695d;--line:#ecd9ca;
--rose:#b9525e;--rose-soft:#f6dcdc;--sage:#5f8a6c;--sage-soft:#e1ecdf;--danger:#b3261e;
--corneum:#fbf3ec;--epi:#f0cdb6;--dermis:#e4a99a;--hypo:#f6e2c8;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#1d1512;--surface:#281e1a;--sunken:#231a17;--ink:#f6e9df;--muted:#c4a698;--line:#3c2e28;
--rose:#e48a93;--rose-soft:#3d2427;--sage:#93b89c;--sage-soft:#22302a;--danger:#f19a91;
--corneum:#4a3830;--epi:#5b3f33;--dermis:#6e4140;--hypo:#43332a;color-scheme:dark}}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--ink);font-family:"Figtree",system-ui,sans-serif;font-size:16px;line-height:1.5;-webkit-text-size-adjust:100%}
.wrap{max-width:1040px;margin:0 auto;padding:max(12px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) 48px max(16px,env(safe-area-inset-left));display:grid;gap:14px}
h1{font-family:"Fraunces",Georgia,serif;font-variation-settings:"SOFT" 100;font-weight:650;font-size:clamp(1.55rem,6vw,2.3rem);line-height:1.12;margin:8px 0 4px;letter-spacing:-.01em;text-wrap:balance}
h2{font-family:"Fraunces",Georgia,serif;font-variation-settings:"SOFT" 100;font-weight:600;font-size:1.15rem;margin:0 0 10px}
h3{font-size:.75rem;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin:14px 0 6px}
.muted{color:var(--muted);margin:0}.small{font-size:.8rem}
.top{display:grid;gap:14px}
@media (min-width:840px){.top{grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);align-items:stretch}}
.hero{position:relative;overflow:hidden;background:var(--surface);border:1px solid var(--line);border-radius:22px;padding:0 18px 18px}
.skin{display:block;width:calc(100% + 36px);height:56px;margin:0 -18px 8px}
.chip{display:inline-block;font-size:.8rem;font-weight:600;border:1px solid var(--line);border-radius:999px;padding:3px 11px;color:var(--ink);text-decoration:none;background:var(--surface)}
.chip.derm{background:var(--rose-soft);border-color:transparent;color:var(--rose)}
.chip.ok{background:var(--sage-soft);border-color:transparent;color:var(--sage)}
.card{background:var(--surface);border:1px solid var(--line);border-radius:18px;padding:16px;min-width:0}
.goals{display:grid;grid-template-columns:1fr 1fr;gap:8px 14px;align-content:center}
.goals .g{display:grid}
.goals .k{font-size:.72rem;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.goals .v{font-family:"Fraunces",Georgia,serif;font-variation-settings:"SOFT" 100;font-size:1.45rem;font-weight:600;font-variant-numeric:tabular-nums;line-height:1.2}
.goals .v.accent{color:var(--rose)}
.bar{grid-column:1/-1;height:10px;background:var(--sunken);border-radius:99px;overflow:hidden;margin-bottom:6px}
.bar span{display:block;height:100%;background:linear-gradient(90deg,var(--epi),var(--rose));border-radius:99px;transition:width .6s}
.bar.week span{background:linear-gradient(90deg,var(--sage-soft),var(--sage))}
.goals .note{grid-column:1/-1;margin:0;font-size:.82rem;color:var(--muted)}
.cols{display:grid;gap:14px}
@media (min-width:840px){.cols{grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:start}}
.col{display:grid;gap:14px;min-width:0}
.head{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px}
.head h2{margin:0}
.timer.on{border-color:var(--rose);box-shadow:0 0 0 3px var(--rose-soft)}
.pulse{width:10px;height:10px;border-radius:50%;background:var(--rose);animation:p 1.4s infinite}
@keyframes p{0%,100%{opacity:1}50%{opacity:.3}}
@media (prefers-reduced-motion:reduce){.pulse{animation:none}.bar span{transition:none}}
.run{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.big{font-family:"Fraunces",Georgia,serif;font-size:clamp(2.2rem,11vw,3rem);font-weight:600;font-variant-numeric:tabular-nums;color:var(--rose);line-height:1.05}
.stack{display:grid;gap:10px}
.row{display:flex;gap:10px;justify-content:space-between;align-items:center;flex-wrap:wrap}
textarea,input,select{font:inherit;font-size:16px;color:var(--ink);background:var(--sunken);border:1px solid var(--line);border-radius:12px;padding:11px 12px;width:100%;min-width:0}
textarea{resize:vertical}
.btn{font:inherit;font-weight:700;border:0;border-radius:12px;padding:12px 18px;min-height:44px;background:var(--ink);color:var(--surface);cursor:pointer}
.btn.go{background:var(--sage);color:#fff}
.btn.stop{background:var(--rose);color:#fff}
.btn.ghost{background:transparent;color:var(--ink);border:1px solid var(--line)}
.btn:disabled{opacity:.55}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:12px;overflow:hidden}
.seg button{font:inherit;border:0;background:transparent;color:var(--ink);padding:10px 16px;min-height:44px;cursor:pointer}
.seg button.on{background:var(--rose-soft);color:var(--rose);font-weight:700}
.list{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.item{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:2px 12px;align-items:center;padding:10px 12px;border-radius:14px;background:var(--sunken)}
.item.proposed{border:1.5px dashed var(--rose);background:transparent}
.item.done .ttl{text-decoration:line-through;color:var(--muted)}
.item.started{box-shadow:inset 4px 0 0 var(--rose)}
.tm{font-weight:700;font-variant-numeric:tabular-nums;min-width:3em}
.ttl{min-width:0;overflow-wrap:anywhere}.ttl.wide{grid-column:1/3}
.ttl small{display:block;color:var(--muted);font-size:.8rem}
.pri{color:var(--rose);margin-right:4px}
.st{font-size:.75rem;color:var(--muted)}.s-started{color:var(--rose);font-weight:700}.s-done{color:var(--sage)}
.acts{grid-column:1/-1;display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap}
.acts button{font:inherit;font-size:.85rem;border:1px solid var(--line);background:var(--surface);color:var(--ink);border-radius:10px;padding:7px 12px;min-height:36px;cursor:pointer}
.acts button.danger{color:var(--danger)}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:end}
@media (min-width:520px){.grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
.grid label{display:grid;gap:4px;font-size:.85rem;color:var(--muted)}
.tt{width:100%;border-collapse:collapse;font-size:.9rem;margin-top:14px}
.tt th{text-align:left;color:var(--muted);font-weight:400;font-size:.75rem;padding:4px 6px;border-bottom:1px solid var(--line)}
.tt td{padding:7px 6px;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}
.tt td.over{color:var(--rose);font-weight:700}
details{margin-top:14px;font-size:.92rem}
summary{cursor:pointer;font-weight:700;min-height:32px}
details ol{padding-left:20px;margin:8px 0}
.url{flex:1;min-width:0;overflow-wrap:anywhere;background:var(--sunken);border:1px solid var(--line);border-radius:10px;padding:8px;font-size:.78rem}
.chat .log{display:grid;gap:8px;max-height:min(52vh,420px);overflow-y:auto;padding:4px 2px 10px;margin-bottom:8px}
.bubble{max-width:88%;padding:9px 12px;border-radius:16px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:.95rem;line-height:1.45}
.bubble.model{background:var(--sunken);border-bottom-left-radius:6px;justify-self:start}
.bubble.user{background:var(--rose-soft);color:var(--ink);border-bottom-right-radius:6px;justify-self:end}
.send{flex-wrap:nowrap;align-items:flex-end}
.send textarea{flex:1}
.chore-item{background:var(--sage-soft)}
.web{grid-column:1/-1;border:1px solid var(--line);border-radius:14px;padding:10px 12px 12px;display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));margin:0}
.web legend{font-weight:700;padding:0 6px;color:var(--ink)}
.web .small{grid-column:1/-1}
.foot{margin-top:14px}
.lbl{display:grid;gap:4px;font-size:.85rem;color:var(--muted)}
.login{max-width:440px;width:100%;justify-self:center}
.link{font:inherit;border:0;background:none;color:var(--rose);font-weight:700;padding:0;cursor:pointer;text-decoration:underline}
a.btn{text-decoration:none;display:inline-flex;align-items:center}
.toast{background:var(--sage-soft);color:var(--sage);border-radius:12px;padding:10px 14px;font-weight:700}
.error{border:1px solid var(--danger);color:var(--danger);border-radius:12px;padding:10px 14px}
button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible,summary:focus-visible{outline:2px solid var(--rose);outline-offset:2px}
`}</style>
  );
}
