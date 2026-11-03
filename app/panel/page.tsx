"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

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
};
type Settings = {
  tz: string;
  morning_time: string;
  evening_time: string;
  work_start: string;
  work_end: string;
  checkin_minutes: number;
};
type State = {
  user: Settings;
  google: { available: boolean; connected: boolean; connectUrl: string | null };
  bot: string | null;
  tasks: Task[];
  inbox: Task[];
};
type Proposal = { batchId: string; label: string; placed: Task[]; unplaced: { title: string }[] };

const STATUS: Record<string, string> = {
  proposed: "Öneri",
  scheduled: "Planlı",
  started: "Devam ediyor",
  done: "Bitti",
};

export default function Panel() {
  const [data, setData] = useState<State | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [text, setText] = useState("");
  const [day, setDay] = useState<"auto" | "tomorrow">("auto");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [settings, setSettings] = useState<Settings | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/panel", { cache: "no-store" });
    if (r.status === 401) return setNeedLogin(true);
    const j = (await r.json()) as State;
    setData(j);
    setSettings(j.user);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function post(body: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/panel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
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

  async function plan(e?: React.FormEvent, overrideText?: string) {
    e?.preventDefault();
    const j = await post({ action: "plan", text: overrideText ?? text, day });
    if (j?.proposal) setProposal(j.proposal);
  }

  async function commit() {
    if (!proposal) return;
    const j = await post({ action: "commit", batchId: proposal.batchId });
    if (j) {
      setData(j);
      setProposal(null);
      setText("");
      flash(data?.google.connected ? "Takvime eklendi. Hatırlatmalar Telegram'dan gelecek." : "Plana eklendi. Hatırlatmalar Telegram'dan gelecek.");
    }
  }

  async function discard() {
    if (!proposal) return;
    const j = await post({ action: "discard", batchId: proposal.batchId });
    if (j) setData(j);
    setProposal(null);
  }

  async function taskAction(action: "done" | "later" | "cancel", taskId: string) {
    const j = await post({ action, taskId });
    if (j) setData(j);
  }

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!settings) return;
    const { tz: _tz, ...rest } = settings;
    const j = await post({ action: "settings", settings: rest });
    if (j) {
      setData(j);
      flash("Ayarlar kaydedildi.");
    }
  }

  function flash(m: string) {
    setToast(m);
    setTimeout(() => setToast(""), 3500);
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

  const todayKey = dayKey.format(new Date());
  const tomorrowKey = dayKey.format(new Date(Date.now() + 86_400_000));
  const dayTitle = (k: string, sample: string) =>
    k === todayKey ? "Bugün" : k === tomorrowKey ? "Yarın" : fmtDay.format(new Date(sample));

  if (needLogin) {
    return (
      <main className="wrap">
        <Style />
        <header className="top">
          <h1>Odak <span>Asistanı</span></h1>
        </header>
        <section className="card">
          <h2>Panele giriş</h2>
          <p>Telegram'da bota <b>/panel</b> yazın. Size bu cihaz için bir giriş linki göndereceğim; şifre gerekmez.</p>
          <p className="muted">Bota daha önce hiç yazmadıysanız önce <b>/start</b> yazın.</p>
        </section>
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

  return (
    <main className="wrap">
      <Style />
      <header className="top">
        <h1>Odak <span>Asistanı</span></h1>
        <div className="chips">
          {data.google.connected ? (
            <span className="chip ok">Google Takvim bağlı</span>
          ) : data.google.connectUrl ? (
            <a className="chip warn" href={data.google.connectUrl}>Google Takvim'i bağla</a>
          ) : (
            <span className="chip">Google Takvim kurulmadı</span>
          )}
          {data.bot && (
            <a className="chip" href={`https://t.me/${data.bot}`}>@{data.bot}</a>
          )}
        </div>
      </header>

      {toast && <div className="toast" role="status">{toast}</div>}
      {error && <div className="error" role="alert">{error}</div>}

      <section className="card">
        <h2>Yeni işler</h2>
        {!proposal ? (
          <form onSubmit={plan} className="stack">
            <label htmlFor="isler" className="muted">
              Aklındakileri yaz: virgülle veya alt alta. Süre ("2 saat", "30 dk") ve öncelik ("!", "acil") ekleyebilirsin.
            </label>
            <textarea
              id="isler"
              rows={4}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={"raporu bitir 2 saat\nbankayı ara!\nbelki market"}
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
            <p className="muted">{proposal.label} için önerim. Uygunsa takvime ekle.</p>
            <ul className="list">
              {proposal.placed.map((t) => (
                <li key={t.id} className="item proposed">
                  <span className="time">{fmtTime.format(new Date(t.scheduled_start!))}–{fmtTime.format(new Date(t.scheduled_end!))}</span>
                  <span className="title">{t.priority === 1 && <b className="pri">!</b>}{t.title}</span>
                </li>
              ))}
            </ul>
            {proposal.unplaced.length > 0 && (
              <p className="muted">Sığmayanlar: {proposal.unplaced.map((t) => t.title).join(", ")}</p>
            )}
            <div className="row">
              <button className="btn ghost" onClick={discard} disabled={busy}>Vazgeç</button>
              <button className="btn" onClick={commit} disabled={busy}>
                {data.google.connected ? "Takvime ekle" : "Plana ekle"}
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Plan</h2>
        {groups.length === 0 && <p className="muted">Önümüzdeki 7 gün için planlı iş yok.</p>}
        {groups.map(([k, tasks]) => (
          <div key={k} className="day">
            <h3>{dayTitle(k, tasks[0].scheduled_start!)}</h3>
            <ul className="list">
              {tasks.map((t) => (
                <li key={t.id} className={`item ${t.status}`}>
                  <span className="time">{fmtTime.format(new Date(t.scheduled_start!))}</span>
                  <span className="title">
                    {t.priority === 1 && <b className="pri">!</b>}
                    {t.title}
                    {t.first_step && t.status !== "done" && <small>İlk adım: {t.first_step}</small>}
                  </span>
                  <span className={`status s-${t.status}`}>{STATUS[t.status]}</span>
                  {t.status !== "done" && (
                    <span className="acts">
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
                <span className="title">{t.title}</span>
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
          <label>Sabah planı<input type="time" value={settings.morning_time} onChange={(e) => setSettings({ ...settings, morning_time: e.target.value })} /></label>
          <label>Akşam özeti<input type="time" value={settings.evening_time} onChange={(e) => setSettings({ ...settings, evening_time: e.target.value })} /></label>
          <label>Mesai başı<input type="time" value={settings.work_start} onChange={(e) => setSettings({ ...settings, work_start: e.target.value })} /></label>
          <label>Mesai sonu<input type="time" value={settings.work_end} onChange={(e) => setSettings({ ...settings, work_end: e.target.value })} /></label>
          <label>Odak yoklaması (dk)<input type="number" min={10} max={90} value={settings.checkin_minutes} onChange={(e) => setSettings({ ...settings, checkin_minutes: Number(e.target.value) })} /></label>
          <button className="btn" disabled={busy}>Kaydet</button>
        </form>
      </section>
    </main>
  );
}

function Style() {
  return (
    <style>{`
@import url('https://fonts.googleapis.com/css2?family=Atkinson+Hyperlegible:wght@400;700&family=Bricolage+Grotesque:opsz,wght@12..96,700&display=swap');
:root{--bg:#eaf0ee;--card:#fff;--ink:#15201e;--muted:#586764;--line:#d3dcd9;--accent:#d9581f;--calm:#2c6d65;--calm-soft:#dcece9;--ok:#2f7d4f;--danger:#b3261e;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#0e1413;--card:#172020;--ink:#e5eeec;--muted:#94a5a1;--line:#2a3634;--accent:#f0743f;--calm:#67b9ad;--calm-soft:#1d3330;--ok:#6cc08e;--danger:#ef8a80;color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font-family:"Atkinson Hyperlegible",system-ui,sans-serif;font-size:16px;line-height:1.5}
.wrap{max-width:760px;margin:0 auto;padding:20px max(16px,env(safe-area-inset-left)) 48px;display:grid;gap:16px}
.top{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px}
h1{font-family:"Bricolage Grotesque",system-ui,sans-serif;font-size:1.8rem;margin:0;letter-spacing:-.02em}
h1 span{color:var(--accent)}
h2{font-size:1.1rem;margin:0 0 10px}
h3{font-size:.8rem;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:14px 0 6px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px}
.muted{color:var(--muted);margin:0}
.chips{display:flex;gap:8px;flex-wrap:wrap}
.chip{font-size:.85rem;border:1px solid var(--line);border-radius:999px;padding:4px 12px;color:var(--ink);text-decoration:none;background:var(--card)}
.chip.ok{border-color:var(--ok);color:var(--ok)}
.chip.warn{border-color:var(--accent);color:var(--accent);font-weight:700}
.stack{display:grid;gap:12px}
.row{display:flex;gap:10px;justify-content:space-between;align-items:center;flex-wrap:wrap}
textarea,input{font:inherit;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:10px 12px;width:100%}
.btn{font:inherit;font-weight:700;border:0;border-radius:10px;padding:10px 16px;background:var(--calm);color:var(--card);cursor:pointer}
.btn.ghost{background:transparent;color:var(--ink);border:1px solid var(--line)}
.btn:disabled{opacity:.55}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:10px;overflow:hidden}
.seg button{font:inherit;border:0;background:transparent;color:var(--ink);padding:8px 14px;cursor:pointer}
.seg button.on{background:var(--calm-soft);color:var(--calm);font-weight:700}
.list{list-style:none;margin:0;padding:0;display:grid;gap:6px}
.item{display:grid;grid-template-columns:auto 1fr auto;gap:4px 12px;align-items:center;padding:10px 12px;border-radius:10px;background:var(--bg)}
.item.proposed{border:1.5px dashed var(--calm);background:transparent}
.item.done .title{text-decoration:line-through;color:var(--muted)}
.item.started{box-shadow:inset 3px 0 0 var(--accent)}
.time{font-variant-numeric:tabular-nums;font-weight:700;min-width:3.2em}
.title{min-width:0;overflow-wrap:anywhere}
.title small{display:block;color:var(--muted);font-size:.8rem}
.pri{color:var(--accent);margin-right:4px}
.status{font-size:.75rem;color:var(--muted)}
.s-started{color:var(--accent);font-weight:700}.s-done{color:var(--ok)}
.acts{grid-column:1/-1;display:flex;gap:6px;justify-content:flex-end}
.acts button{font:inherit;font-size:.85rem;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:8px;padding:4px 10px;cursor:pointer}
.acts button.danger{color:var(--danger)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;align-items:end}
.grid label{display:grid;gap:4px;font-size:.9rem;color:var(--muted)}
.toast{background:var(--calm-soft);color:var(--calm);border-radius:10px;padding:10px 14px;font-weight:700}
.error{background:transparent;border:1px solid var(--danger);color:var(--danger);border-radius:10px;padding:10px 14px}
button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
`}</style>
  );
}
