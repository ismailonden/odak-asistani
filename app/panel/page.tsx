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
  days7?: { date: string; minutes: number }[];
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
const NAV = [
  { id: "panel", label: "Panel", icon: "home" },
  { id: "plan", label: "Çalışma Planı", icon: "calendar" },
  { id: "hedefler", label: "Hedeflerim", icon: "target" },
  { id: "raporlar", label: "Raporlar", icon: "chart" },
  { id: "ayarlar", label: "Ayarlar", icon: "gear" },
] as const;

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
/** Sınav gününe kalan tam gün (kullanıcının yerel takvim gününe göre) */
function daysUntil(date: string, tz: string): number {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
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
  const [showPw, setShowPw] = useState(false);
  const [active, setActive] = useState<string>("panel");
  const chatEnd = useRef<HTMLDivElement>(null);

  const accept = useCallback((j: State) => {
    setData(j);
    setSettings({ ...j.user, password: "" });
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

  // Menüde hangi bölümde olunduğunu işaretle
  useEffect(() => {
    if (!data) return;
    const els = NAV.map((n) => document.getElementById(n.id)).filter(Boolean) as HTMLElement[];
    const io = new IntersectionObserver(
      (entries) => {
        const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (vis[0]) setActive(vis[0].target.id);
      },
      { rootMargin: "-20% 0px -60% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [data]);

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
    const t = msg.trim();
    if (!t || busy) return;
    setMsg("");
    setPendingMsg(t);
    const j = await post({ action: "chat", text: t });
    setPendingMsg("");
    if (j) {
      accept(j);
      setProposal(j.proposal ?? null);
    } else setMsg(t);
  }
  useEffect(() => {
    const log = chatEnd.current?.parentElement;
    if (log) log.scrollTop = log.scrollHeight;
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
  function goto(id: string) {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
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
      <div className="login-page">
        <Style />
        <Brand />
        <Hero name="Zeynep" />
        <Login
          onDone={() => {
            setNeedLogin(false);
            load();
          }}
        />
      </div>
    );
  }
  if (!data || !settings) {
    return (
      <div className="login-page">
        <Style />
        <p className="muted">Yükleniyor…</p>
      </div>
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
  const examLeft = u.exam_date ? daysUntil(u.exam_date, tz) : null;
  const todayKey = dayKey.format(new Date());
  const tomorrowKey = dayKey.format(new Date(Date.now() + 86_400_000));
  const dayTitle = (k: string, sample: string) => (k === todayKey ? "Bugün" : k === tomorrowKey ? "Yarın" : fmtDay.format(new Date(sample)));
  const timerTasks = data.tasks.filter((t) => (t.status === "scheduled" || t.status === "started") && t.kind !== "gunluk");
  const days7 = data.timer.days7 ?? [];
  const maxDay = Math.max(u.daily_goal_minutes, ...days7.map((d) => d.minutes), 1);

  return (
    <div className="shell">
      <Style />

      <aside className="side" aria-label="Menü">
        <Brand />
        <nav className="nav">
          {NAV.map((n) => (
            <a
              key={n.id}
              href={`#${n.id}`}
              className={active === n.id ? "on" : ""}
              aria-current={active === n.id ? "true" : undefined}
              onClick={(e) => {
                e.preventDefault();
                goto(n.id);
              }}
            >
              <Icon name={n.icon} />
              <span>{n.label}</span>
            </a>
          ))}
        </nav>
        <Note />
      </aside>

      <main className="main" id="panel">
        <Countdown days={examLeft} date={u.exam_date} tz={tz} onSet={() => goto("ayarlar")} />

        <div className="row2 top">
          <Hero name={u.display_name} />

          <section className="card goals" id="hedefler" aria-label="Hedefler">
            <Stat icon="calendar" label="Günlük Hedef" value={fmtDur(u.daily_goal_minutes)} pct={pctDay} tone="rose" />
            <Stat icon="target" label="Bugün Çalışılan" value={fmtDur(today)} accent />
            <Stat icon="calendar" label="Haftalık Hedef" value={fmtDur(u.weekly_goal_minutes)} pct={pctWeek} tone="sage" />
            <Stat icon="zap" label="Hedefe Kalan" value={leftWeek ? fmtDur(leftWeek) : "Tamam ✓"} />
            <p className="goal-note">
              <Icon name="chart" />
              Bu hafta {fmtDur(week)} çalıştın · Haftalık hedefin %{Math.round(pctWeek)}'ü tamamlandı.
            </p>
          </section>
        </div>

        {toast && <div className="toast" role="status">{toast}</div>}
        {error && <div className="error" role="alert">{error}</div>}

        <div className="row2">
          <div className="col">
            <section className={`card timer${running ? " on" : ""}`}>
              <TimerArt />
              <div className="timer-body">
                <div className="head">
                  <h2>
                    <Icon name="timer" /> Kronometre
                  </h2>
                  {running && <span className="pulse" aria-hidden="true" />}
                </div>
                {running ? (
                  <div className="run">
                    <div>
                      <div className="big">{clock(now - Date.parse(running.started_at))}</div>
                      <div className="muted">
                        {running.label} · başlangıç {fmtTime.format(new Date(running.started_at))}
                      </div>
                    </div>
                    <button className="btn stop wide" onClick={timerStop} disabled={busy}>
                      <Icon name="stop" /> Durdur
                    </button>
                  </div>
                ) : (
                  <div className="stack">
                    <label className="field">
                      <Icon name="layers" />
                      <select aria-label="Hangi konu" value={pick} onChange={(e) => setPick(e.target.value)}>
                        <option value="">Serbest çalışma</option>
                        {timerTasks.map((t) => (
                          <option key={t.id} value={t.id}>
                            {fmtTime.format(new Date(t.scheduled_start!))} · {t.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    {!pick && (
                      <label className="field">
                        <Icon name="message" />
                        <input aria-label="Ne çalışıyorsun" placeholder="Ne çalışıyorsun? (ör. Dermatoloji soru)" value={label} onChange={(e) => setLabel(e.target.value)} />
                      </label>
                    )}
                    <button className="btn go wide" onClick={() => timerStart(pick || null, label)} disabled={busy}>
                      <Icon name="play" /> Başlat
                    </button>
                  </div>
                )}
                {data.timer.byTask.length > 0 && (
                  <table className="tt">
                    <thead>
                      <tr>
                        <th>Bu hafta</th>
                        <th>Tahmin</th>
                        <th>Gerçek</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.timer.byTask.slice(0, 6).map((t) => (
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
                  <details className="tip">
                    <summary>
                      <Icon name="phone" /> iPhone: telefona iki kez dokunarak başlat / durdur
                    </summary>
                    <ol>
                      <li>
                        Kısayollar'da yeni kısayol açın, <b>URL'nin İçeriğini Al</b> ekleyin ve aşağıdaki bağlantıyı yapıştırın.
                      </li>
                      <li>
                        <b>Sonucu Göster</b> ekleyin, adını "Kronometre" koyun.
                      </li>
                      <li>
                        Ayarlar → Erişilebilirlik → Dokunma → <b>Arkaya Dokunma</b> → Çift Dokunma → Kronometre. (iPhone 15 Pro ve sonrasında Ayarlar → Eylem Düğmesi → Kısayol da olur.)
                      </li>
                    </ol>
                    <div className="row">
                      <code className="url">{data.timer.shortcutUrl}</code>
                      <button className="btn ghost" type="button" onClick={copy}>
                        {copied ? "Kopyalandı" : "Kopyala"}
                      </button>
                    </div>
                    <p className="muted small">Bu bağlantı size özel; paylaşmayın.</p>
                  </details>
                )}
              </div>
            </section>

            <section className="card" id="asistan">
              <h2>
                <Icon name={data.ai ? "message" : "check"} /> {data.ai ? "Planlama asistanı" : "Bugün ne çalışacaksın?"}
              </h2>
              {data.ai && (
                <div className="chat">
                  <div className="log" aria-live="polite">
                    {data.chat.length === 0 && !pendingMsg && (
                      <p className="muted">Sohbet eder gibi yaz: kaçta başlayacağını, kaç saat çalışacağını, konuları ve günlük işlerini. Eksikleri sorup planı birlikte çıkaralım.</p>
                    )}
                    {data.chat.map((m, i) => (
                      <div key={i} className={`bubble ${m.role}`}>
                        {m.text}
                      </div>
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
                  <button className="btn plum" disabled={busy || !msg.trim()} aria-label="Gönder">
                    <Icon name="send" />
                  </button>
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
                    placeholder={"Dermatoloji tekrar 1 saat\nFarmakoloji 100 soru 1,5 saat!\nMikrobiyoloji özet 45 dk"}
                  />
                  <div className="row">
                    <div className="seg" role="group" aria-label="Gün">
                      <button type="button" className={day === "auto" ? "on" : ""} onClick={() => setDay("auto")}>
                        <Icon name="calendar" /> Bugün
                      </button>
                      <button type="button" className={day === "tomorrow" ? "on" : ""} onClick={() => setDay("tomorrow")}>
                        Yarın
                      </button>
                    </div>
                    <button className="btn plum" disabled={busy || !text.trim()}>
                      <Icon name="check" /> {busy ? "Planlanıyor…" : "Planı çıkar"}
                    </button>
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
                          {t.kind === "gunluk" && <span aria-label="Günlük iş">🏠 </span>}
                          {t.priority === 1 && <b className="pri">!</b>}
                          {t.title}
                          <small>
                            {fmtTime.format(new Date(t.scheduled_start!))}–{fmtTime.format(new Date(t.scheduled_end!))}
                          </small>
                        </span>
                      </li>
                    ))}
                  </ul>
                  {proposal.unplaced.length > 0 && <p className="muted">Sığmayanlar: {proposal.unplaced.map((t) => t.title).join(", ")}</p>}
                  <div className="row">
                    <button className="btn ghost" onClick={discard} disabled={busy}>
                      Vazgeç
                    </button>
                    <button className="btn plum" onClick={commit} disabled={busy}>
                      <Icon name="check" /> {data.google.connected ? "Takvime ekle" : "Plana ekle"}
                    </button>
                  </div>
                </div>
              )}
            </section>

            <section className="card" id="raporlar">
              <h2>
                <Icon name="chart" /> Son 7 gün
              </h2>
              <div className="bars" role="img" aria-label={`Son 7 gün: ${days7.map((d) => `${d.date} ${fmtDur(d.minutes)}`).join(", ")}`}>
                {days7.map((d) => {
                  const h = (d.minutes / maxDay) * 100;
                  const isToday = d.date === todayKey;
                  return (
                    <div key={d.date} className={`bar-col${isToday ? " today" : ""}`}>
                      <span className="bar-val">{d.minutes ? fmtDur(d.minutes) : ""}</span>
                      <span className="bar-track">
                        <span className="bar-goal" style={{ bottom: `${(u.daily_goal_minutes / maxDay) * 100}%` }} />
                        <span className="bar-fill" style={{ height: `${Math.max(h, d.minutes ? 3 : 0)}%` }} />
                      </span>
                      <span className="bar-day">{new Intl.DateTimeFormat("tr-TR", { weekday: "short", timeZone: "UTC" }).format(new Date(`${d.date}T12:00:00Z`))}</span>
                    </div>
                  );
                })}
              </div>
              <p className="muted small">Kesikli çizgi günlük hedefin ({fmtDur(u.daily_goal_minutes)}).</p>
            </section>
          </div>

          <div className="col">
            <section className="card" id="plan">
              <div className="head">
                <h2>
                  <Icon name="calendar" /> Çalışma planı
                </h2>
                <div className="head-acts">
                  {data.google.connected ? (
                    <span className="chip ok">Takvim bağlı</span>
                  ) : data.google.connectUrl ? (
                    <a className="chip" href={data.google.connectUrl}>
                      Takvimi bağla
                    </a>
                  ) : null}
                  <button className="chip btnchip" type="button" onClick={() => goto("asistan")}>
                    <Icon name="pencil" /> Planı düzenle
                  </button>
                </div>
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
                          {t.kind === "gunluk" && <span aria-label="Günlük iş">🏠 </span>}
                          {t.priority === 1 && <b className="pri">!</b>}
                          <b className="name">{t.title}</b>
                          {t.first_step && t.status !== "done" && <small>İlk adım: {t.first_step}</small>}
                        </span>
                        <span className={`st s-${t.status}`}>{STATUS[t.status]}</span>
                        {t.status !== "done" && (
                          <span className="acts">
                            {running?.task_id !== t.id && t.kind !== "gunluk" && (
                              <button className="a-go" onClick={() => timerStart(t.id)} disabled={busy}>
                                <Icon name="play" /> Başlat
                              </button>
                            )}
                            <button onClick={() => taskAction("done", t.id)} disabled={busy}>
                              <Icon name="check" /> Bitti
                            </button>
                            <button onClick={() => taskAction("later", t.id)} disabled={busy}>
                              <Icon name="chevron" /> Sonra
                            </button>
                            <button onClick={() => taskAction("cancel", t.id)} disabled={busy} className="danger">
                              <Icon name="trash" /> Sil
                            </button>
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
                <h2>
                  <Icon name="inbox" /> Bekleyenler
                </h2>
                <ul className="list">
                  {data.inbox.map((t) => (
                    <li key={t.id} className="item">
                      <span className="ttl wide">{t.title}</span>
                      <span className="acts">
                        <button onClick={() => taskAction("cancel", t.id)} disabled={busy} className="danger">
                          <Icon name="trash" /> Sil
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
                <button
                  className="btn plum"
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

            <section className="card" id="ayarlar">
              <h2>
                <Icon name="gear" /> Ayarlar
              </h2>
              <form onSubmit={saveSettings} className="settings">
                <Field icon="user" label="İsim">
                  <input value={settings.display_name} onChange={(e) => setSettings({ ...settings, display_name: e.target.value })} />
                </Field>
                <Field icon="calendar" label="Sınav tarihi">
                  <input type="date" value={settings.exam_date ?? ""} onChange={(e) => setSettings({ ...settings, exam_date: e.target.value || null })} />
                </Field>
                <Field icon="target" label="Günlük hedef (saat)">
                  <input type="number" min={0.5} max={16} step={0.5} value={settings.daily_goal_minutes / 60} onChange={(e) => setSettings({ ...settings, daily_goal_minutes: Math.round(Number(e.target.value) * 60) })} />
                </Field>
                <Field icon="chart" label="Haftalık hedef (saat)">
                  <input type="number" min={1} max={100} step={1} value={settings.weekly_goal_minutes / 60} onChange={(e) => setSettings({ ...settings, weekly_goal_minutes: Math.round(Number(e.target.value) * 60) })} />
                </Field>
                <Field icon="play" label="Çalışma başı">
                  <input type="time" value={settings.work_start} onChange={(e) => setSettings({ ...settings, work_start: e.target.value })} />
                </Field>
                <Field icon="flag" label="Çalışma sonu">
                  <input type="time" value={settings.work_end} onChange={(e) => setSettings({ ...settings, work_end: e.target.value })} />
                </Field>
                <Field icon="sun" label="Sabah planı">
                  <input type="time" value={settings.morning_time} onChange={(e) => setSettings({ ...settings, morning_time: e.target.value })} />
                </Field>
                <Field icon="moon" label="Akşam özeti">
                  <input type="time" value={settings.evening_time} onChange={(e) => setSettings({ ...settings, evening_time: e.target.value })} />
                </Field>
                <Field icon="bell" label="Saate mesaj aralığı (dk)">
                  <input type="number" min={10} max={90} value={settings.checkin_minutes} onChange={(e) => setSettings({ ...settings, checkin_minutes: Number(e.target.value) })} />
                </Field>

                <div className="web">
                  <p className="web-title">
                    <Icon name="laptop" /> Web girişi {u.has_password && <Icon name="check" />}
                  </p>
                  <Field label="Kullanıcı adı">
                    <input autoComplete="username" value={settings.login_name ?? ""} onChange={(e) => setSettings({ ...settings, login_name: e.target.value })} placeholder="ör. zeynep" />
                  </Field>
                  <Field label={u.has_password ? "Yeni şifre" : "Şifre belirle"}>
                    <span className="pw">
                      <input
                        type={showPw ? "text" : "password"}
                        autoComplete="new-password"
                        value={settings.password ?? ""}
                        onChange={(e) => setSettings({ ...settings, password: e.target.value })}
                        placeholder={u.has_password ? "••••••" : "en az 6 karakter"}
                      />
                      <button type="button" className="eye" onClick={() => setShowPw(!showPw)} aria-label={showPw ? "Şifreyi gizle" : "Şifreyi göster"}>
                        <Icon name="eye" />
                      </button>
                    </span>
                  </Field>
                  <div className="web-acts">
                    <button className="btn rose wide" disabled={busy}>
                      <Icon name="check" /> Kaydet
                    </button>
                    {data.telegram.linked ? (
                      <span className="btn soft wide" aria-label="Telegram bağlı">
                        <Icon name="send" /> Telegram bağlı
                      </span>
                    ) : data.telegram.linkUrl ? (
                      <a className="btn soft wide" href={data.telegram.linkUrl} target="_blank" rel="noreferrer">
                        <Icon name="send" /> Telegram'ı bağla
                      </a>
                    ) : null}
                    <button
                      className="btn ghost wide"
                      type="button"
                      onClick={async () => {
                        await fetch("/api/login", { method: "DELETE" });
                        location.reload();
                      }}
                    >
                      <Icon name="logout" /> Çıkış yap
                    </button>
                  </div>
                </div>
              </form>
            </section>
          </div>
        </div>
      </main>

      <nav className="tabbar" aria-label="Hızlı menü">
        {NAV.map((n) => (
          <a
            key={n.id}
            href={`#${n.id}`}
            className={active === n.id ? "on" : ""}
            onClick={(e) => {
              e.preventDefault();
              goto(n.id);
            }}
          >
            <Icon name={n.icon} />
            <span>{n.label.replace("Çalışma ", "")}</span>
          </a>
        ))}
      </nav>
    </div>
  );
}

function Field({ icon, label, children }: { icon?: string; label: string; children: React.ReactNode }) {
  return (
    <label className="f">
      <span className="f-l">
        {icon && <Icon name={icon} />}
        {label}
      </span>
      {children}
    </label>
  );
}

function Stat({ icon, label, value, pct, tone, accent }: { icon: string; label: string; value: string; pct?: number; tone?: "rose" | "sage"; accent?: boolean }) {
  return (
    <div className="stat">
      <span className="stat-ic">
        <Icon name={icon} />
      </span>
      <div className="stat-b">
        <span className="k">{label}</span>
        <span className={`v${accent ? " accent" : ""}`}>{value}</span>
        {pct !== undefined && (
          <span className="mini">
            <span className={`mini-bar ${tone ?? "rose"}`} role="progressbar" aria-label={label} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
              <span style={{ width: `${pct}%` }} />
            </span>
            <span className="pct">%{Math.round(pct)}</span>
          </span>
        )}
      </div>
    </div>
  );
}

function Countdown({ days, date, tz, onSet }: { days: number | null; date: string | null; tz: string; onSet: () => void }) {
  if (days === null || days < 0) {
    return (
      <button type="button" className="countdown empty" onClick={onSet}>
        <span className="cd-ic">
          <Icon name="calendar" />
        </span>
        <span className="cd-t">
          <b>TUS'a kalan gün</b>
          <span>{days !== null ? "Sınav tarihi geçmiş; yeni tarihi Ayarlar'dan gir." : "Sınav tarihini Ayarlar'dan gir, geri sayım burada başlasın."}</span>
        </span>
        <Icon name="chevron" />
      </button>
    );
  }
  const weeks = Math.floor(days / 7);
  const long = new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "long", year: "numeric", weekday: "long", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
  return (
    <section className="countdown" aria-label="TUS'a kalan gün">
      <span className="cd-ic">
        <Icon name="hourglass" />
      </span>
      <span className="cd-num">
        <b>{days === 0 ? "Bugün" : days}</b>
        {days > 0 && <span>gün</span>}
      </span>
      <span className="cd-t">
        <b>{days === 0 ? "Sınav günü! Başarılar 💪" : "TUS'a kalan"}</b>
        <span>
          {long}
          {days > 13 ? ` · yaklaşık ${weeks} hafta` : ""}
        </span>
      </span>
      <span className="cd-tag">{tz === "Europe/Istanbul" ? "Türkiye saati" : tz}</span>
    </section>
  );
}

function Brand() {
  return (
    <div className="brand">
      <svg className="brand-ic" viewBox="0 0 48 40" aria-hidden="true">
        <path d="M4 8c6-3 13-3 20 1v26c-7-4-14-4-20-1z" fill="var(--rose-soft)" stroke="var(--rose)" strokeWidth="2" strokeLinejoin="round" />
        <path d="M44 8c-6-3-13-3-20 1v26c7-4 14-4 20-1z" fill="var(--rose-soft)" stroke="var(--rose)" strokeWidth="2" strokeLinejoin="round" />
        <path d="M9 14c3-1 7-1 10 1M9 19c3-1 7-1 10 1M29 15c3-2 7-2 10-1M29 20c3-2 7-2 10-1" stroke="var(--rose)" strokeWidth="1.4" fill="none" strokeLinecap="round" />
        <path d="M42 1l1 2.5 2.5 1-2.5 1L42 8l-1-2.5-2.5-1 2.5-1z" fill="var(--rose)" />
      </svg>
      <div>
        <b>Odak Asistanı</b>
        <span>Çalışma · Odak · Plan · İlerleme</span>
      </div>
    </div>
  );
}

function Note() {
  return (
    <figure className="note">
      <span className="pin" aria-hidden="true" />
      <blockquote>Küçük ama istikrarlı adımlar, büyük hedeflere götürür. ♡</blockquote>
      <svg className="note-leaf" viewBox="0 0 80 40" aria-hidden="true">
        <path d="M4 36C24 30 44 20 70 6" stroke="var(--leaf-dark)" strokeWidth="1.6" fill="none" strokeLinecap="round" />
        {[14, 28, 42, 56].map((x, i) => (
          <g key={x}>
            <ellipse cx={x} cy={33 - i * 7} rx="7" ry="3" transform={`rotate(-40 ${x} ${33 - i * 7})`} fill="var(--leaf)" />
            <ellipse cx={x + 5} cy={36 - i * 7} rx="7" ry="3" transform={`rotate(20 ${x + 5} ${36 - i * 7})`} fill="var(--leaf)" />
          </g>
        ))}
      </svg>
    </figure>
  );
}

function Hero({ name }: { name: string }) {
  return (
    <header className="hero card">
      <div className="hero-text">
        <span className="chip derm">
          <Icon name="target" /> Hedef: Dermatoloji
        </span>
        <h1>
          Hadi {name || "Zeynep"},<br />
          <em>TUS'u başaracaksın!</em> <span className="heart">♡</span>
        </h1>
        <p className="muted">Her çalışılan dakika, hedefine bir adım daha yaklaştırıyor.</p>
      </div>
      <HeroArt />
    </header>
  );
}

/** Masa başı: pencere ışığı, sarmaşık, TUS kitapları, kalemlik, kupa ve steteskop */
function HeroArt() {
  return (
    <svg className="hero-art" viewBox="0 0 300 220" aria-hidden="true">
      <defs>
        <linearGradient id="win" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="var(--glow-1)" />
          <stop offset="1" stopColor="var(--glow-2)" />
        </linearGradient>
      </defs>
      <rect x="120" y="0" width="190" height="150" rx="14" fill="url(#win)" />
      <path d="M215 0v150M120 75h190" stroke="var(--surface)" strokeWidth="6" opacity=".7" />
      <path d="M0 196c60-14 130-10 300-4v28H0z" fill="var(--sunken)" />
      {/* sarmaşık */}
      <path d="M300 4c-30 6-40 26-42 52s6 40 14 60" stroke="var(--leaf-dark)" strokeWidth="2" fill="none" />
      {[[262, 30], [252, 52], [258, 76], [266, 98], [286, 18], [276, 116]].map(([x, y], i) => (
        <ellipse key={i} cx={x} cy={y} rx="11" ry="6" transform={`rotate(${i % 2 ? 35 : -30} ${x} ${y})`} fill={i % 3 ? "var(--leaf)" : "var(--leaf-dark)"} />
      ))}
      {/* kitaplar */}
      <rect x="92" y="164" width="120" height="22" rx="4" fill="var(--book-1)" />
      <rect x="92" y="164" width="10" height="22" fill="var(--book-edge)" />
      <rect x="100" y="142" width="108" height="22" rx="4" fill="var(--book-2)" />
      <text x="150" y="158" fontSize="11" fontWeight="700" fill="var(--book-text)" fontFamily="Fraunces, Georgia, serif" letterSpacing="1">TUS</text>
      <rect x="96" y="186" width="124" height="10" rx="3" fill="var(--book-3)" />
      {/* kalemlik */}
      <rect x="120" y="96" width="30" height="46" rx="6" fill="var(--cup)" />
      <path d="M126 96l-4-30M134 96l2-36M142 96l8-28" stroke="var(--ink-soft)" strokeWidth="3" strokeLinecap="round" />
      {/* kupa */}
      <rect x="214" y="128" width="46" height="50" rx="10" fill="var(--mug)" />
      <path d="M260 140c14 0 14 24 0 24" stroke="var(--mug)" strokeWidth="6" fill="none" />
      <path d="M237 146c-4-6-12-2-8 4l8 8 8-8c4-6-4-10-8-4z" fill="var(--rose)" opacity=".8" />
      <path d="M228 120c-6-8 6-12 0-22M242 118c-6-8 6-12 0-22" stroke="var(--steam)" strokeWidth="2.5" fill="none" strokeLinecap="round" />
      {/* steteskop */}
      <path d="M60 206c10-30 60-30 90-12s70 18 96 4" stroke="var(--ink-soft)" strokeWidth="4" fill="none" strokeLinecap="round" />
      <circle cx="250" cy="196" r="9" fill="var(--steth)" stroke="var(--ink-soft)" strokeWidth="3" />
      <circle cx="60" cy="206" r="5" fill="var(--ink-soft)" />
    </svg>
  );
}

/** Kum saati, kitap ve sarmaşık (kronometre kartı) */
function TimerArt() {
  return (
    <svg className="timer-art" viewBox="0 0 150 300" aria-hidden="true">
      <path d="M0 0c40 10 54 40 60 80" stroke="var(--leaf-dark)" strokeWidth="2" fill="none" />
      {[[16, 10], [34, 22], [48, 40], [56, 62], [22, 34], [8, 26]].map(([x, y], i) => (
        <ellipse key={i} cx={x} cy={y} rx="12" ry="6" transform={`rotate(${i % 2 ? 40 : -20} ${x} ${y})`} fill={i % 2 ? "var(--leaf)" : "var(--leaf-dark)"} />
      ))}
      <rect x="20" y="246" width="110" height="20" rx="5" fill="var(--book-2)" />
      <rect x="28" y="232" width="96" height="16" rx="5" fill="var(--book-1)" />
      <rect x="40" y="110" width="72" height="10" rx="4" fill="var(--wood)" />
      <rect x="40" y="220" width="72" height="10" rx="4" fill="var(--wood)" />
      <path d="M50 120h52c0 30-20 38-20 45s20 15 20 55H50c0-40 20-48 20-55s-20-15-20-45z" fill="var(--glass)" stroke="var(--wood)" strokeWidth="3" />
      <path d="M58 132h36c-2 14-14 20-18 26-4-6-16-12-18-26z" fill="var(--sand)" />
      <path d="M58 218c4-18 14-22 18-26 4 4 14 8 18 26z" fill="var(--sand)" />
      <path d="M76 160v34" stroke="var(--sand)" strokeWidth="2" strokeDasharray="2 4" />
      <path d="M118 86l8-10M126 100l12-4M110 80l2-12" stroke="var(--rose)" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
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
    fetch("/api/login")
      .then((r) => r.json())
      .then((j) => setSignupOpen(Boolean(j.signupOpen)))
      .catch(() => {});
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
      <h2>
        <Icon name="user" /> {mode === "login" ? "Panele giriş" : "Hesap oluştur"}
      </h2>
      <form onSubmit={submit} className="stack">
        <Field icon="user" label="Kullanıcı adı">
          <input autoComplete="username" value={name} onChange={(e) => setName(e.target.value)} placeholder="ör. zeynep" />
        </Field>
        <Field icon="lock" label="Şifre">
          <input type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {err && (
          <p className="error" role="alert">
            {err}
          </p>
        )}
        <button className="btn rose wide" disabled={busy || !name || !password}>
          {busy ? "Bekle…" : mode === "login" ? "Giriş yap" : "Hesabı oluştur"}
        </button>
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

/** Sade çizgi ikonlar (24×24, 1.8 kalınlık) */
const PATHS: Record<string, string> = {
  home: "M3 11l9-7 9 7M5 10v10h5v-6h4v6h5V10",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M8 14h2M12 14h2M16 14h0M8 17h2",
  target: "M12 3a9 9 0 1 0 9 9M12 7a5 5 0 1 0 5 5M12 11a1 1 0 1 0 1 1M12 12l7-7M16 5h3v3",
  chart: "M4 20h16M6 16v-4M10 16V8M14 16v-6M18 16V5",
  gear: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z",
  timer: "M10 2h4M12 14l3-3M12 22a8 8 0 1 0 0-16 8 8 0 0 0 0 16z",
  layers: "M12 3l9 5-9 5-9-5zM3 13l9 5 9-5M3 17l9 5 9-5",
  message: "M4 5h16v11H9l-5 4zM8 9h8M8 12h5",
  play: "M8 5l11 7-11 7z",
  stop: "M7 7h10v10H7z",
  check: "M5 12l5 5 9-10",
  chevron: "M9 6l6 6-6 6",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  pencil: "M4 20l4-1 11-11-3-3L5 16zM14 6l3 3",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1-4 4-6 8-6s7 2 8 6",
  flag: "M5 21V4M5 4h11l-2 4 2 4H5",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  moon: "M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z",
  bell: "M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4",
  laptop: "M5 5h14v10H5zM3 19h18",
  send: "M21 3L10 14M21 3l-7 18-4-7-7-4z",
  logout: "M15 4h4v16h-4M10 8l-4 4 4 4M6 12h11",
  zap: "M13 2L4 14h7l-1 8 9-12h-7z",
  phone: "M8 2h8v20H8zM11 18h2",
  inbox: "M4 13l2-8h12l2 8M4 13v6h16v-6h-5l-1 2h-4l-1-2z",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  lock: "M6 11h12v10H6zM8 11V7a4 4 0 1 1 8 0v4",
  hourglass: "M6 2h12M6 22h12M7 2c0 6 10 6 10 10s-10 4-10 10M17 2c0 6-10 6-10 10s10 4 10 10",
};

function Icon({ name }: { name: string }) {
  return (
    <svg className="ic" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name] ?? ""} />
    </svg>
  );
}

function Style() {
  return (
    <style>{`
@import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght,SOFT@9..144,500..700,100&family=Figtree:wght@400;500;600;700&display=swap');
:root{--bg:#f6ece6;--surface:#fffaf6;--sunken:#f6e9e2;--ink:#3a2622;--ink-soft:#6c5149;--muted:#8a6f66;--line:#efdcd2;
--rose:#b9525e;--rose-2:#c96b73;--rose-soft:#f7dfde;--plum:#8e5470;--sage:#5f8a6c;--sage-soft:#e1ecdf;--danger:#b3261e;
--leaf:#9cbb83;--leaf-dark:#6f9a63;--glow-1:#fde9df;--glow-2:#f6d6cc;--book-1:#d98c8c;--book-2:#e9b7ad;--book-3:#c97a7d;--book-edge:#f8efe8;--book-text:#7a3c40;
--cup:#f0d2b8;--mug:#fbf3ed;--steam:#e6c9be;--steth:#c9cfd4;--wood:#d7b49a;--glass:#fbefe9;--sand:#e9a9a4;
--shadow:0 1px 2px rgba(120,60,50,.05),0 8px 24px rgba(120,60,50,.06);color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#1b1412;--surface:#261c19;--sunken:#211815;--ink:#f6e9e2;--ink-soft:#d3bbb1;--muted:#c0a397;--line:#3a2c27;
--rose:#e48a93;--rose-2:#e9a0a6;--rose-soft:#3d2629;--plum:#c48aa8;--sage:#93b89c;--sage-soft:#223029;--danger:#f19a91;
--leaf:#5f7f52;--leaf-dark:#4b6a40;--glow-1:#3a2a26;--glow-2:#2e221f;--book-1:#8f5257;--book-2:#a8706b;--book-3:#7a464a;--book-edge:#d9c7bd;--book-text:#f6e1df;
--cup:#6d5240;--mug:#e7dcd5;--steam:#7a5f57;--steth:#9aa1a7;--wood:#8f6f5a;--glass:#3a2b27;--sand:#c0787a;
--shadow:0 1px 2px rgba(0,0,0,.3),0 8px 24px rgba(0,0,0,.25);color-scheme:dark}}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--ink);font-family:"Figtree",system-ui,sans-serif;font-size:16px;line-height:1.5;-webkit-text-size-adjust:100%}
html{scroll-behavior:smooth;scroll-padding-top:16px}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
.ic{width:1.15em;height:1.15em;flex:none;vertical-align:-.2em}
h1,h2,.brand b,.v,.big,.cd-num b{font-family:"Fraunces",Georgia,serif;font-variation-settings:"SOFT" 100}
h1{font-weight:650;font-size:clamp(1.7rem,4.6vw,2.6rem);line-height:1.1;margin:12px 0 8px;letter-spacing:-.01em;text-wrap:balance}
h1 em{font-style:normal;color:var(--rose)}
.heart{color:var(--rose);font-family:system-ui;font-weight:400}
h2{font-weight:600;font-size:1.2rem;margin:0 0 12px;display:flex;align-items:center;gap:10px}
h2 .ic{color:var(--rose);width:1.3em;height:1.3em}
h3{font-size:.75rem;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin:16px 0 8px}
.muted{color:var(--muted);margin:0}.small{font-size:.82rem}

/* yerleşim */
.shell{display:grid;grid-template-columns:minmax(0,1fr);min-height:100vh}
.side{display:none}
.main{display:grid;gap:16px;padding:max(14px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) calc(88px + env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left));max-width:1280px;width:100%;margin:0 auto;min-width:0}
.row2{display:grid;gap:16px;min-width:0}
.col{display:grid;gap:16px;align-content:start;min-width:0}
@media (min-width:900px){.row2{grid-template-columns:minmax(0,1.12fr) minmax(0,1fr)}.row2.top{grid-template-columns:minmax(0,1.3fr) minmax(0,1fr)}}
@media (min-width:1100px){
  .shell{grid-template-columns:232px minmax(0,1fr)}
  .side{display:flex;flex-direction:column;gap:28px;position:sticky;top:0;height:100vh;padding:28px 18px;border-right:1px solid var(--line);background:color-mix(in srgb,var(--surface) 55%,var(--bg))}
  .main{padding:24px 28px 40px}
  .tabbar{display:none!important}
}
.card{background:var(--surface);border:1px solid var(--line);border-radius:22px;padding:20px;min-width:0;box-shadow:var(--shadow);scroll-margin-top:16px}

/* marka ve menü */
.brand{display:flex;align-items:center;gap:12px}
.brand-ic{width:48px;height:40px;flex:none}
.brand b{display:block;font-size:1.35rem;font-weight:600;line-height:1.1}
.brand span{display:block;font-size:.72rem;color:var(--muted);margin-top:2px}
.nav{display:grid;gap:4px}
.nav a{display:flex;align-items:center;gap:12px;padding:11px 14px;border-radius:14px;color:var(--ink);text-decoration:none;font-weight:500}
.nav a .ic{width:1.3em;height:1.3em;color:var(--ink-soft)}
.nav a:hover{background:var(--sunken)}
.nav a.on{background:var(--rose-soft);font-weight:700}
.nav a.on .ic{color:var(--rose)}
.note{margin:auto 0 0;position:relative;background:#f9e3d1;color:#5b3d33;border-radius:6px;padding:26px 18px 34px;transform:rotate(-4deg);box-shadow:0 10px 20px rgba(120,60,50,.12);font-family:"Fraunces",Georgia,serif;font-size:.98rem;line-height:1.45;text-align:center}
@media (prefers-color-scheme:dark){.note{background:#4a3329;color:#f3dfd3}}
.note blockquote{margin:0}
.pin{position:absolute;top:-8px;left:50%;width:16px;height:16px;margin-left:-8px;border-radius:50%;background:var(--rose-2);box-shadow:inset -3px -3px 0 rgba(0,0,0,.12)}
.note-leaf{position:absolute;right:-8px;bottom:-12px;width:80px;height:40px}
.tabbar{position:fixed;left:0;right:0;bottom:0;z-index:20;display:grid;grid-template-columns:repeat(5,1fr);background:color-mix(in srgb,var(--surface) 92%,transparent);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border-top:1px solid var(--line);padding:6px max(6px,env(safe-area-inset-right)) calc(6px + env(safe-area-inset-bottom)) max(6px,env(safe-area-inset-left))}
.tabbar a{display:grid;justify-items:center;gap:2px;padding:6px 2px;border-radius:12px;color:var(--muted);text-decoration:none;font-size:.68rem;font-weight:600;min-height:48px}
.tabbar a .ic{width:1.45em;height:1.45em}
.tabbar a.on{color:var(--rose);background:var(--rose-soft)}

/* geri sayım */
.countdown{display:flex;align-items:center;gap:14px;padding:12px 18px;border-radius:20px;border:1px solid var(--line);background:linear-gradient(100deg,var(--rose-soft),var(--surface) 70%);box-shadow:var(--shadow);color:var(--ink);font:inherit;text-align:left;min-width:0}
button.countdown{cursor:pointer;width:100%}
.cd-ic{display:grid;place-items:center;width:44px;height:44px;border-radius:14px;background:var(--surface);color:var(--rose);flex:none;border:1px solid var(--line)}
.cd-ic .ic{width:1.5em;height:1.5em}
.cd-num{display:flex;align-items:baseline;gap:6px;flex:none}
.cd-num b{font-size:clamp(2rem,6vw,2.6rem);font-weight:650;color:var(--rose);line-height:1;font-variant-numeric:tabular-nums}
.cd-num span{font-weight:600;color:var(--rose)}
.cd-t{display:grid;min-width:0;flex:1}
.cd-t b{font-weight:700}
.cd-t span{color:var(--muted);font-size:.88rem}
.cd-tag{font-size:.72rem;color:var(--muted);border:1px solid var(--line);border-radius:99px;padding:3px 10px;background:var(--surface);flex:none}
@media (max-width:560px){.cd-tag{display:none}.countdown{padding:12px 14px;gap:12px}}

/* hero */
.hero{position:relative;overflow:hidden;display:grid;grid-template-columns:minmax(0,1fr);padding:22px 22px 0;background:linear-gradient(135deg,var(--surface),var(--rose-soft) 140%)}
.hero-text{position:relative;z-index:1;padding-bottom:18px}
.hero-art{display:block;width:100%;max-width:340px;height:auto;justify-self:end;margin:-6px -8px 0 0}
@media (min-width:640px){.hero{grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:end}.hero-text{padding-bottom:26px;align-self:center}.hero-art{max-width:400px;margin:0 -22px 0 -10px}}
.chip{display:inline-flex;align-items:center;gap:6px;font-size:.82rem;font-weight:600;border:1px solid var(--line);border-radius:999px;padding:5px 12px;color:var(--ink);text-decoration:none;background:var(--surface);font-family:inherit;cursor:pointer}
.chip.derm{background:var(--rose-soft);border-color:transparent;color:var(--rose)}
.chip.ok{background:var(--sage-soft);border-color:transparent;color:var(--sage);cursor:default}

/* hedef kutuları */
.goals{display:grid;grid-template-columns:1fr 1fr;gap:12px;align-content:center}
.stat{display:flex;gap:12px;align-items:flex-start;background:var(--sunken);border-radius:16px;padding:14px;min-width:0}
.stat-ic{display:grid;place-items:center;width:42px;height:42px;border-radius:12px;background:var(--surface);color:var(--rose);flex:none;border:1px solid var(--line)}
.stat-ic .ic{width:1.4em;height:1.4em}
.stat-b{display:grid;min-width:0;flex:1}
.stat .k{font-size:.8rem;color:var(--muted)}
.stat .v{font-size:1.45rem;font-weight:650;line-height:1.2;font-variant-numeric:tabular-nums}
.stat .v.accent{color:var(--rose)}
.mini{display:flex;align-items:center;gap:8px;margin-top:6px}
.mini-bar{flex:1;height:7px;border-radius:99px;background:var(--line);overflow:hidden}
.mini-bar span{display:block;height:100%;border-radius:99px;transition:width .6s}
.mini-bar.rose span{background:linear-gradient(90deg,var(--rose-2),var(--rose))}
.mini-bar.sage span{background:linear-gradient(90deg,var(--leaf),var(--sage))}
.pct{font-size:.72rem;color:var(--muted);font-variant-numeric:tabular-nums}
.goal-note{grid-column:1/-1;margin:0;display:flex;gap:8px;align-items:center;background:var(--sunken);border-radius:12px;padding:10px 14px;font-size:.86rem;color:var(--ink-soft)}
.goal-note .ic{color:var(--rose)}
@media (max-width:420px){.goals{gap:10px}.stat{padding:12px;gap:10px}.stat-ic{width:36px;height:36px}.stat .v{font-size:1.25rem}}

/* kronometre */
.timer{display:grid;grid-template-columns:minmax(0,1fr);gap:4px;overflow:hidden;position:relative}
.timer-art{display:none}
@media (min-width:640px){.timer{grid-template-columns:120px minmax(0,1fr);padding-left:0}.timer-art{display:block;width:120px;height:auto;align-self:center;margin-left:-6px}}
.timer.on{border-color:var(--rose);box-shadow:0 0 0 3px var(--rose-soft),var(--shadow)}
.head{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;flex-wrap:wrap}
.head h2{margin:0}
.head-acts{display:flex;gap:8px;flex-wrap:wrap}
.pulse{width:10px;height:10px;border-radius:50%;background:var(--rose);animation:p 1.4s infinite}
@keyframes p{0%,100%{opacity:1}50%{opacity:.3}}
@media (prefers-reduced-motion:reduce){.pulse{animation:none}.mini-bar span{transition:none}}
.run{display:grid;gap:12px}
.big{font-size:clamp(2.4rem,9vw,3.2rem);font-weight:600;font-variant-numeric:tabular-nums;color:var(--rose);line-height:1.05}
.stack{display:grid;gap:10px}
.row{display:flex;gap:10px;justify-content:space-between;align-items:center;flex-wrap:wrap}
textarea,input,select{font:inherit;font-size:16px;color:var(--ink);background:var(--sunken);border:1px solid var(--line);border-radius:14px;padding:11px 14px;width:100%;min-width:0}
textarea{resize:vertical}
.field{display:flex;align-items:center;gap:10px;background:var(--sunken);border:1px solid var(--line);border-radius:14px;padding:0 14px}
.field .ic{color:var(--ink-soft);width:1.3em;height:1.3em}
.field input,.field select{border:0;background:transparent;padding:12px 0}
.field:focus-within{outline:2px solid var(--rose);outline-offset:1px}
.btn{font:inherit;font-weight:700;border:0;border-radius:14px;padding:12px 18px;min-height:46px;background:var(--ink);color:var(--surface);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:8px;text-decoration:none}
.btn.wide{width:100%}
.btn.go{background:linear-gradient(180deg,#6f9b78,var(--sage));color:#fff;box-shadow:0 6px 14px rgba(95,138,108,.25)}
.btn.stop,.btn.rose{background:linear-gradient(180deg,var(--rose-2),var(--rose));color:#fff;box-shadow:0 6px 14px rgba(185,82,94,.22)}
.btn.plum{background:linear-gradient(180deg,#a2678a,var(--plum));color:#fff}
.btn.soft{background:var(--sage-soft);color:var(--sage)}
.btn.ghost{background:var(--surface);color:var(--ink);border:1px solid var(--line)}
.btn:disabled{opacity:.55;cursor:default}
.tt{width:100%;border-collapse:collapse;font-size:.9rem;margin-top:16px}
.tt th{text-align:left;color:var(--muted);font-weight:500;font-size:.78rem;padding:4px 6px;border-bottom:1px solid var(--line)}
.tt td{padding:8px 6px;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}
.tt td:first-child{max-width:12em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tt th:not(:first-child),.tt td:not(:first-child){text-align:center}
.tt td:last-child{font-weight:700}
.tt td.over{color:var(--rose)}
.tip{margin-top:14px;font-size:.9rem;background:var(--sunken);border-radius:14px;padding:10px 14px}
.tip summary{cursor:pointer;font-weight:600;display:flex;gap:8px;align-items:center;list-style:none;min-height:28px}
.tip summary::-webkit-details-marker{display:none}
.tip ol{padding-left:20px;margin:8px 0}
.url{flex:1;min-width:0;overflow-wrap:anywhere;background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:8px;font-size:.78rem}

/* sohbet ve plan */
.seg{display:inline-flex;border:1px solid var(--line);border-radius:14px;overflow:hidden;background:var(--surface)}
.seg button{font:inherit;border:0;background:transparent;color:var(--ink);padding:10px 16px;min-height:46px;cursor:pointer;display:inline-flex;gap:6px;align-items:center}
.seg button.on{background:var(--rose-soft);color:var(--rose);font-weight:700}
.chat .log{display:grid;gap:8px;max-height:min(50vh,420px);overflow-y:auto;padding:4px 2px 10px;margin-bottom:8px;align-content:start}
.bubble{max-width:88%;padding:10px 14px;border-radius:18px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:.95rem;line-height:1.45}
.bubble.model{background:var(--sunken);border-bottom-left-radius:6px;justify-self:start}
.bubble.user{background:var(--rose-soft);border-bottom-right-radius:6px;justify-self:end}
.send{flex-wrap:nowrap;align-items:flex-end}
.send textarea{flex:1}
.send .btn{min-width:52px;padding:12px}
.list{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.item{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:4px 14px;align-items:center;padding:14px;border-radius:18px;background:var(--sunken);border:1px solid var(--line)}
.item .tm{background:var(--surface);border-radius:12px;padding:8px 12px;font-weight:700;font-variant-numeric:tabular-nums;border:1px solid var(--line)}
.item.proposed{border:1.5px dashed var(--rose);background:transparent}
.item.done .ttl{text-decoration:line-through;color:var(--muted)}
.item.started{box-shadow:inset 4px 0 0 var(--rose)}
.chore-item{background:var(--sage-soft)}
.ttl{min-width:0;overflow-wrap:anywhere;border-left:2px solid var(--line);padding-left:14px}
.ttl .name{font-weight:700}
.ttl.wide{grid-column:1/3;border:0;padding:0}
.ttl small{display:block;color:var(--muted);font-size:.84rem}
.pri{color:var(--rose);margin-right:4px}
.st{font-size:.76rem;font-weight:600;color:var(--sage);background:var(--sage-soft);border-radius:99px;padding:3px 10px}
.st.s-started{color:var(--rose);background:var(--rose-soft)}
.st.s-done{color:var(--muted);background:var(--surface)}
.acts{grid-column:1/-1;display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:6px}
.acts button{font:inherit;font-size:.86rem;font-weight:600;border:1px solid var(--line);background:var(--surface);color:var(--ink);border-radius:12px;padding:8px 14px;min-height:40px;cursor:pointer;display:inline-flex;gap:6px;align-items:center}
.acts button.a-go{background:var(--sage-soft);color:var(--sage);border-color:transparent}
.acts button.danger{color:var(--danger)}
@media (max-width:480px){.item{grid-template-columns:auto minmax(0,1fr)}.item .st{grid-column:2;justify-self:start}.ttl{border:0;padding:0}.acts{justify-content:stretch}.acts button{flex:1;justify-content:center;padding:8px 6px}}
.btnchip .ic{color:var(--rose)}

/* raporlar */
.bars{display:grid;grid-template-columns:repeat(7,1fr);gap:8px;align-items:end;height:180px;padding-top:8px}
.bar-col{display:grid;grid-template-rows:auto 1fr auto;height:100%;gap:4px;text-align:center;min-width:0}
.bar-val{font-size:.68rem;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bar-track{position:relative;background:var(--sunken);border-radius:10px;overflow:hidden}
.bar-fill{position:absolute;left:0;right:0;bottom:0;background:linear-gradient(180deg,var(--rose-2),var(--rose));border-radius:10px 10px 0 0}
.bar-goal{position:absolute;left:0;right:0;border-top:2px dashed var(--sage);z-index:1}
.bar-day{font-size:.75rem;color:var(--muted);text-transform:capitalize}
.bar-col.today .bar-day{color:var(--rose);font-weight:700}

/* ayarlar */
.settings{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
@media (min-width:560px){.settings{grid-template-columns:repeat(3,minmax(0,1fr))}}
.f{display:grid;gap:6px;min-width:0}
.f-l{display:flex;align-items:center;gap:6px;font-size:.82rem;color:var(--muted)}
.f-l .ic{color:var(--ink-soft)}
.web{grid-column:1/-1;display:grid;gap:12px;grid-template-columns:minmax(0,1fr);padding-top:12px;border-top:1px solid var(--line);margin-top:4px}
@media (min-width:560px){.web{grid-template-columns:repeat(3,minmax(0,1fr));align-items:start}.web-title{grid-column:1/3;grid-row:1;align-self:center}.web .f{grid-row:2}.web-acts{grid-column:3;grid-row:1/span 2}}
.web-title{margin:0;font-weight:700;display:flex;gap:8px;align-items:center}
.web-title .ic:last-child{color:var(--sage)}
.web-acts{display:grid;gap:8px}
.web-acts .btn{white-space:nowrap;font-size:.95rem;padding:10px 12px}
.pw{position:relative;display:block}
.pw input{padding-right:46px}
.eye{position:absolute;right:4px;top:50%;transform:translateY(-50%);border:0;background:transparent;color:var(--ink-soft);width:40px;height:40px;cursor:pointer;display:grid;place-items:center}

/* giriş */
.login-page{display:grid;gap:16px;max-width:520px;margin:0 auto;padding:max(20px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) 40px max(16px,env(safe-area-inset-left))}
.login-page .hero-art{max-width:260px}
.login{width:100%}
.link{font:inherit;border:0;background:none;color:var(--rose);font-weight:700;padding:0;cursor:pointer;text-decoration:underline}

.toast{background:var(--sage-soft);color:var(--sage);border-radius:14px;padding:12px 16px;font-weight:700}
.error{border:1px solid var(--danger);color:var(--danger);border-radius:14px;padding:10px 14px;margin:0}
button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible,summary:focus-visible{outline:2px solid var(--rose);outline-offset:2px}
.field input:focus-visible,.field select:focus-visible{outline:none}
`}</style>
  );
}
