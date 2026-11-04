import crypto from "node:crypto";
import { DateTime } from "luxon";
import { db, must } from "./db";
import { busyIntervals, insertEvent } from "./google";
import { scheduleForTask } from "./reminders";
import { ceil5, fmtHM, iso, localAt } from "./time";
import type { ParsedTask, Task, User } from "./types";

type Interval = { s: number; e: number };

const GAP_MIN = 10; // görevler arası geçiş payı (ADHD'de geçişler zaman alır)
const BUFFER = 1.25; // süre tahminine %25 pay

function merge(list: Interval[]): Interval[] {
  const sorted = [...list].sort((a, b) => a.s - b.s);
  const out: Interval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.s <= last.e) last.e = Math.max(last.e, i.e);
    else out.push({ ...i });
  }
  return out;
}

type Day = "auto" | "today" | "tomorrow";

/** Çalışma penceresi: bugün kalan mesai, yoksa yarının mesaisi */
function window(user: User, day: Day) {
  const now = DateTime.now().setZone(user.tz);
  const earliest = DateTime.fromMillis(ceil5(now.plus({ minutes: 5 }).toMillis())).setZone(user.tz);
  const todayEnd = localAt(user.tz, now, user.work_end);
  const tomorrow = day === "tomorrow" || (day === "auto" && earliest.plus({ minutes: 15 }) >= todayEnd);
  if (tomorrow) {
    const d = now.plus({ days: 1 });
    return { date: d, start: localAt(user.tz, d, user.work_start), end: localAt(user.tz, d, user.work_end), label: "Yarın" };
  }
  const ws = localAt(user.tz, now, user.work_start);
  return { date: now, start: earliest > ws ? earliest : ws, end: todayEnd, label: "Bugün" };
}

async function busy(user: User, from: DateTime, to: DateTime): Promise<Interval[]> {
  const list: Interval[] = [];
  // Botun zaten planladığı işler
  const rows = must(
    await db()
      .from("tasks")
      .select("scheduled_start,scheduled_end")
      .eq("user_id", user.id)
      .in("status", ["scheduled", "started"])
      .lt("scheduled_start", iso(to))
      .gt("scheduled_end", iso(from)),
  ) as Pick<Task, "scheduled_start" | "scheduled_end">[];
  for (const r of rows) list.push({ s: Date.parse(r.scheduled_start!), e: Date.parse(r.scheduled_end!) + GAP_MIN * 60_000 });
  // Google Takvim'deki toplantılar vb.
  if (user.google_refresh_token) {
    try {
      list.push(...(await busyIntervals(user, iso(from), iso(to))));
    } catch (e) {
      console.error("freeBusy hatası", e);
    }
  }
  return merge(list);
}

export type Proposal = { batchId: string; placed: Task[]; unplaced: ParsedTask[]; label: string };

/**
 * Görevleri yerleştirir ve 'proposed' olarak kaydeder (takvime henüz yazmaz).
 * Başlama saati verilen işler tam o saate, verilmeyenler boş aralıklara konur.
 */
export async function buildProposal(user: User, items: ParsedTask[], day: Day = "auto"): Promise<Proposal> {
  const w = window(user, day);
  const now = Date.now();
  const placed: { t: ParsedTask; s: number; e: number }[] = [];
  const unplaced: ParsedTask[] = [];

  // 1) Saati belli işler: kullanıcının istediği saatte, söylediği süre kadar
  const fixed = items.filter((t) => t.start && localAt(user.tz, w.date, t.start).toMillis() > now - 60_000);
  const flexible = items.filter((t) => !fixed.includes(t));
  for (const t of fixed) {
    const s = localAt(user.tz, w.date, t.start!).toMillis();
    placed.push({ t, s, e: s + Math.max(5, t.est_minutes) * 60_000 });
  }

  // 2) Saati belirsiz işler: öncelik sırasıyla en erken boşluğa (%25 pay ile)
  const lastFixedEnd = Math.max(0, ...placed.map((p) => p.e));
  const winEnd = Math.max(w.end.toMillis(), lastFixedEnd);
  let taken = merge([
    ...(await busy(user, w.start, DateTime.fromMillis(winEnd).setZone(user.tz))),
    ...placed.map((p) => ({ s: p.s, e: p.e + GAP_MIN * 60_000 })),
  ]);
  const order = flexible.map((t, i) => ({ t, i })).sort((a, b) => a.t.priority - b.t.priority || a.i - b.i);
  for (const { t } of order) {
    const dur = Math.max(10, Math.ceil((t.est_minutes * BUFFER) / 5) * 5) * 60_000;
    let s = w.start.toMillis();
    for (const b of taken) {
      if (b.e <= s) continue;
      if (b.s >= s + dur) break;
      s = ceil5(b.e);
    }
    if (s + dur > winEnd) {
      unplaced.push(t);
      continue;
    }
    placed.push({ t, s, e: s + dur });
    taken = merge([...taken, { s, e: s + dur + GAP_MIN * 60_000 }]);
  }

  placed.sort((a, b) => a.s - b.s);
  const batchId = crypto.randomUUID();
  let rows: Task[] = [];
  if (placed.length) {
    rows = must(
      await db()
        .from("tasks")
        .insert(
          placed.map(({ t, s, e }) => ({
            user_id: user.id,
            batch_id: batchId,
            title: t.title,
            est_minutes: t.est_minutes,
            priority: t.priority,
            first_step: t.first_step,
            kind: t.kind ?? "calisma",
            status: "proposed",
            scheduled_start: new Date(s).toISOString(),
            scheduled_end: new Date(e).toISOString(),
          })),
        )
        .select("*"),
    ) as Task[];
    rows.sort((a, b) => Date.parse(a.scheduled_start!) - Date.parse(b.scheduled_start!));
  }
  return { batchId, placed: rows, unplaced, label: w.label };
}

export function proposalText(user: User, p: Proposal, note = ""): string {
  const lines = p.placed.map(
    (t) => `${fmtHM(t.scheduled_start!, user.tz)}–${fmtHM(t.scheduled_end!, user.tz)}  ${t.kind === "gunluk" ? "🏠" : t.priority === 1 ? "❗" : "📚"} ${t.title}`,
  );
  let text = `🗓️ ${p.label} için önerim:\n\n${lines.join("\n")}`;
  if (p.unplaced.length) text += `\n\nSığmayanlar: ${p.unplaced.map((t) => t.title).join(", ")}`;
  if (note) text += `\n\n${note}`;
  return text;
}

/** Öneri onaylanınca: Google Takvim'e yaz + hatırlatmaları kur */
export async function commitBatch(user: User, batchId: string): Promise<Task[]> {
  const tasks = must(
    await db().from("tasks").select("*").eq("user_id", user.id).eq("batch_id", batchId).eq("status", "proposed"),
  ) as Task[];
  for (const t of tasks) {
    let eventId: string | null = null;
    if (user.google_refresh_token) {
      try {
        eventId = await insertEvent(user, {
          title: `${t.kind === "gunluk" ? "🏠" : "🎯"} ${t.title}`,
          description: t.first_step ? `İlk adım: ${t.first_step}` : "",
          startISO: t.scheduled_start!,
          endISO: t.scheduled_end!,
        });
      } catch (e) {
        console.error("Etkinlik eklenemedi", e);
      }
    }
    must(await db().from("tasks").update({ status: "scheduled", google_event_id: eventId }).eq("id", t.id));
    await scheduleForTask(user, { ...t, status: "scheduled", google_event_id: eventId });
  }
  return tasks;
}

export async function dropBatch(user: User, batchId: string): Promise<ParsedTask[]> {
  const tasks = must(
    await db().from("tasks").delete().eq("user_id", user.id).eq("batch_id", batchId).eq("status", "proposed").select("*"),
  ) as Task[];
  return tasks.map(toParsed);
}

export function toParsed(t: Task): ParsedTask {
  return { title: t.title, est_minutes: t.est_minutes, priority: t.priority, first_step: t.first_step ?? "", kind: t.kind };
}

/** Onaylanmamış tüm önerileri siler (asistan yeni plan önerdiğinde eskisi kalmasın). */
export async function dropAllProposed(user: User) {
  must(await db().from("tasks").delete().eq("user_id", user.id).eq("status", "proposed"));
}
