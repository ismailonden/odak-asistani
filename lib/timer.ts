import { DateTime } from "luxon";
import { db, must } from "./db";
import { patchEvent } from "./google";
import { addReminders, cancelForTask } from "./reminders";
import type { Task, TimeEntry, User } from "./types";

/**
 * Kronometre: Telegram düğmeleri, iPhone kısayolu ve panel aynı fonksiyonları kullanır.
 * Saat yalnızca geri bildirim alır (başladı / X dk oldu / bitti mesajları).
 */

export function fmtDur(min: number): string {
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m} dk`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} sa ${m % 60} dk` : `${h} sa`;
}

const minutesBetween = (a: string, b?: string | null) => (Date.parse(b ?? new Date().toISOString()) - Date.parse(a)) / 60_000;

export async function activeEntry(user: User): Promise<TimeEntry | null> {
  return must(
    await db().from("time_entries").select("*").eq("user_id", user.id).is("ended_at", null).maybeSingle(),
  ) as TimeEntry | null;
}

/** Şu an üzerinde çalışılması gereken iş: başlanmış iş, yoksa saati gelmiş planlı iş. */
export async function currentTask(user: User): Promise<Task | null> {
  const nowISO = new Date().toISOString();
  const started = must(
    await db().from("tasks").select("*").eq("user_id", user.id).eq("kind", "calisma").eq("status", "started").order("started_at", { ascending: false }).limit(1),
  ) as Task[];
  if (started[0]) return started[0];
  const due = must(
    await db()
      .from("tasks")
      .select("*")
      .eq("user_id", user.id)
      .eq("kind", "calisma")
      .eq("status", "scheduled")
      .lte("scheduled_start", new Date(Date.now() + 10 * 60_000).toISOString())
      .gt("scheduled_end", nowISO)
      .order("scheduled_start")
      .limit(1),
  ) as Task[];
  return due[0] ?? null;
}

async function cancelTimerPings(user: User) {
  must(
    await db().from("reminders").update({ status: "cancelled" }).eq("user_id", user.id).eq("kind", "timer").eq("status", "pending"),
  );
}

export async function startTimer(
  user: User,
  opts: { taskId?: string | null; label?: string; source: "telegram" | "kisayol" | "panel" },
): Promise<{ entry: TimeEntry; stopped: { entry: TimeEntry; minutes: number } | null }> {
  const stopped = await stopTimer(user);

  let task: Task | null = null;
  if (opts.taskId) {
    task = must(await db().from("tasks").select("*").eq("id", opts.taskId).eq("user_id", user.id).maybeSingle()) as Task | null;
  }
  // Planlı işe başlandıysa "başladı" durumuna al, başlangıç dürtmelerini sustur
  if (task && task.status === "scheduled") {
    const nowISO = new Date().toISOString();
    must(await db().from("tasks").update({ status: "started", started_at: nowISO }).eq("id", task.id));
    await cancelForTask(task.id, ["prep", "start", "nudge", "checkin"]);
  }
  const label = (task?.title ?? opts.label?.trim()) || "Serbest çalışma";
  const entry = must(
    await db()
      .from("time_entries")
      .insert({ user_id: user.id, task_id: task?.id ?? null, label: label.slice(0, 60), source: opts.source })
      .select("*")
      .single(),
  ) as TimeEntry;

  // Saate düşecek ara bildirimler: her N dakikada bir, 2 saatte "hala çalışıyor musun?"
  const step = Math.max(10, user.checkin_minutes || 25);
  const start = DateTime.fromISO(entry.started_at);
  const rows = [];
  for (let n = step; n < 120; n += step) {
    rows.push({ user_id: user.id, kind: "timer" as const, fire_at: start.plus({ minutes: n }).toUTC().toISO()!, payload: { entry: entry.id, n } });
  }
  rows.push({ user_id: user.id, kind: "timer" as const, fire_at: start.plus({ minutes: 120 }).toUTC().toISO()!, payload: { entry: entry.id, n: 120, stale: true } });
  await addReminders(rows);
  return { entry, stopped };
}

export async function stopTimer(user: User): Promise<{ entry: TimeEntry; minutes: number } | null> {
  const active = await activeEntry(user);
  if (!active) return null;
  const nowISO = new Date().toISOString();
  const entry = must(
    await db().from("time_entries").update({ ended_at: nowISO }).eq("id", active.id).select("*").single(),
  ) as TimeEntry;
  await cancelTimerPings(user);

  // Takvimdeki etkinliği gerçek çalışma saatlerine göre düzelt
  if (entry.task_id && user.google_refresh_token) {
    const task = must(await db().from("tasks").select("*").eq("id", entry.task_id).maybeSingle()) as Task | null;
    if (task?.google_event_id) {
      await patchEvent(user, task.google_event_id, { startISO: task.started_at ?? entry.started_at, endISO: nowISO }).catch(console.error);
    }
  }
  return { entry, minutes: minutesBetween(entry.started_at, nowISO) };
}

export type Totals = {
  total: number;
  byTask: { label: string; taskId: string | null; minutes: number; est: number | null }[];
};

export async function totals(user: User, fromISO: string): Promise<Totals> {
  const entries = must(
    await db().from("time_entries").select("*").eq("user_id", user.id).gte("started_at", fromISO).order("started_at"),
  ) as TimeEntry[];
  const ids = [...new Set(entries.map((e) => e.task_id).filter(Boolean))] as string[];
  const tasks = ids.length
    ? (must(await db().from("tasks").select("id,est_minutes").in("id", ids)) as Pick<Task, "id" | "est_minutes">[])
    : [];
  const est = new Map(tasks.map((t) => [t.id, t.est_minutes]));
  const groups = new Map<string, { label: string; taskId: string | null; minutes: number; est: number | null }>();
  let total = 0;
  for (const e of entries) {
    const m = minutesBetween(e.started_at, e.ended_at);
    total += m;
    const key = e.task_id ?? `serbest:${e.label}`;
    const g = groups.get(key) ?? { label: e.label, taskId: e.task_id, minutes: 0, est: e.task_id ? est.get(e.task_id) ?? null : null };
    g.minutes += m;
    groups.set(key, g);
  }
  return { total, byTask: [...groups.values()].sort((a, b) => b.minutes - a.minutes) };
}

export function dayStart(user: User, days = 0): string {
  return DateTime.now().setZone(user.tz).minus({ days }).startOf("day").toUTC().toISO()!;
}

export function weekStart(user: User): string {
  return DateTime.now().setZone(user.tz).startOf("week").toUTC().toISO()!;
}
