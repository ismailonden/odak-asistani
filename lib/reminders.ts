import { DateTime } from "luxon";
import { db, must } from "./db";
import { iso, nextLocal } from "./time";
import type { ReminderKind, Task, User } from "./types";

type NewReminder = {
  user_id: string;
  task_id?: string | null;
  kind: ReminderKind;
  fire_at: string;
  payload?: Record<string, unknown>;
};

export async function addReminders(rows: NewReminder[]) {
  if (!rows.length) return;
  must(await db().from("reminders").insert(rows));
}

/** Bir görev için tüm zinciri kurar: hazırlık → başla → dürtme ×2 → süre doldu */
export async function scheduleForTask(user: User, task: Task) {
  const s = DateTime.fromISO(task.scheduled_start!);
  const e = DateTime.fromISO(task.scheduled_end!);
  const now = DateTime.now();
  const base = { user_id: user.id, task_id: task.id };
  const rows: NewReminder[] = [];
  const prep = s.minus({ minutes: 10 });
  if (prep > now.plus({ minutes: 1 })) rows.push({ ...base, kind: "prep", fire_at: iso(prep) });
  rows.push({ ...base, kind: "start", fire_at: iso(s < now ? now : s) });
  rows.push({ ...base, kind: "nudge", fire_at: iso(s.plus({ minutes: 5 })), payload: { n: 1 } });
  rows.push({ ...base, kind: "nudge", fire_at: iso(s.plus({ minutes: 15 })), payload: { n: 2 } });
  rows.push({ ...base, kind: "end", fire_at: iso(e) });
  await addReminders(rows);
}

/** Başladım'a basılınca: odak yoklamaları (ör. her 25 dk), bitişten 5 dk öncesine kadar */
export async function scheduleCheckins(user: User, task: Task) {
  const end = DateTime.fromISO(task.scheduled_end!).minus({ minutes: 5 });
  const step = Math.max(10, user.checkin_minutes);
  const rows: NewReminder[] = [];
  for (let t = DateTime.now().plus({ minutes: step }); t < end; t = t.plus({ minutes: step })) {
    rows.push({ user_id: user.id, task_id: task.id, kind: "checkin", fire_at: iso(t) });
  }
  await addReminders(rows);
}

export async function cancelForTask(taskId: string, kinds?: ReminderKind[]) {
  let q = db().from("reminders").update({ status: "cancelled" }).eq("task_id", taskId).eq("status", "pending");
  if (kinds) q = q.in("kind", kinds);
  must(await q);
}

/** Sabah planlama ve akşam kapanış hatırlatmaları (her gönderimden sonra ertesi gün yeniden kurulur) */
export async function ensureDaily(user: User, kinds: ("morning" | "evening")[] = ["morning", "evening"]) {
  for (const kind of kinds) {
    const existing = must(
      await db().from("reminders").select("id").eq("user_id", user.id).eq("kind", kind).eq("status", "pending").limit(1),
    ) as { id: number }[];
    if (existing.length) continue;
    const time = kind === "morning" ? user.morning_time : user.evening_time;
    await addReminders([{ user_id: user.id, kind, fire_at: iso(nextLocal(user.tz, time)) }]);
  }
}

export async function resetDaily(user: User, kind: "morning" | "evening") {
  must(
    await db().from("reminders").update({ status: "cancelled" }).eq("user_id", user.id).eq("kind", kind).eq("status", "pending"),
  );
  await ensureDaily(user, [kind]);
}
