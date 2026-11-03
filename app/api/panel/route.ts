import { DateTime } from "luxon";
import { parseTasks } from "@/lib/claude";
import { config } from "@/lib/config";
import { db, getUserById, must } from "@/lib/db";
import { env } from "@/lib/env";
import { connectLink, deleteEvent, patchEvent } from "@/lib/google";
import { buildProposal, commitBatch, dropBatch } from "@/lib/planner";
import { cancelForTask, resetDaily } from "@/lib/reminders";
import { sessionUser } from "@/lib/session";
import { isValidHM, iso } from "@/lib/time";
import { activeEntry, dayStart, startTimer, stopTimer, totals, weekStart } from "@/lib/timer";
import type { Task, User } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const json = (data: unknown, status = 200) => Response.json(data, { status });

async function auth(req: Request): Promise<User | null> {
  await config();
  const id = sessionUser(req);
  if (!id) return null;
  try {
    return await getUserById(id);
  } catch {
    return null;
  }
}

async function state(user: User) {
  const now = DateTime.now().setZone(user.tz);
  const tasks = must(
    await db()
      .from("tasks")
      .select("*")
      .eq("user_id", user.id)
      .in("status", ["proposed", "scheduled", "started", "done"])
      .gte("scheduled_start", iso(now.startOf("day")))
      .lt("scheduled_start", iso(now.plus({ days: 7 }).endOf("day")))
      .order("scheduled_start"),
  ) as Task[];
  const inbox = must(
    await db().from("tasks").select("*").eq("user_id", user.id).eq("status", "inbox").order("created_at"),
  ) as Task[];
  const cfg = await config();
  const [active, today, week] = await Promise.all([activeEntry(user), totals(user, dayStart(user)), totals(user, weekStart(user))]);
  return {
    timer: {
      active,
      today: Math.round(today.total),
      week: Math.round(week.total),
      byTask: week.byTask.map((t) => ({ ...t, minutes: Math.round(t.minutes) })),
      shortcutUrl: user.shortcut_key ? `${env.appUrl}/api/kisayol?k=${user.shortcut_key}` : null,
    },
    user: {
      tz: user.tz,
      morning_time: user.morning_time.slice(0, 5),
      evening_time: user.evening_time.slice(0, 5),
      work_start: user.work_start.slice(0, 5),
      work_end: user.work_end.slice(0, 5),
      checkin_minutes: user.checkin_minutes,
      display_name: user.display_name,
      daily_goal_minutes: user.daily_goal_minutes,
      weekly_goal_minutes: user.weekly_goal_minutes,
      exam_date: user.exam_date,
    },
    google: {
      available: env.hasGoogle,
      connected: Boolean(user.google_refresh_token),
      connectUrl: env.hasGoogle ? connectLink(user.id) : null,
    },
    bot: cfg.bot_username ?? null,
    tasks,
    inbox,
  };
}

export async function GET(req: Request) {
  const user = await auth(req);
  if (!user) return json({ error: "giris" }, 401);
  return json(await state(user));
}

type Body = {
  action: string;
  text?: string;
  day?: "auto" | "tomorrow";
  batchId?: string;
  taskId?: string;
  settings?: Partial<Record<"morning_time" | "evening_time" | "work_start" | "work_end", string>> & {
    checkin_minutes?: number;
    display_name?: string;
    daily_goal_minutes?: number;
    weekly_goal_minutes?: number;
    exam_date?: string | null;
  };
};

export async function POST(req: Request) {
  const user = await auth(req);
  if (!user) return json({ error: "giris" }, 401);
  const b = (await req.json().catch(() => ({}))) as Body;

  switch (b.action) {
    case "plan": {
      const text = String(b.text ?? "").slice(0, 3000);
      const nowLocal = DateTime.now().setZone(user.tz).toFormat("cccc dd LLLL yyyy HH:mm", { locale: "tr" });
      const { tasks } = await parseTasks(text, nowLocal);
      if (!tasks.length) return json({ error: "Yapılacak bir iş bulamadım. İşleri virgülle veya alt alta yazın." }, 400);
      const p = await buildProposal(user, tasks, b.day === "tomorrow" ? "tomorrow" : "auto");
      return json({ proposal: { batchId: p.batchId, label: p.label, placed: p.placed, unplaced: p.unplaced } });
    }
    case "commit":
      await commitBatch(user, String(b.batchId));
      return json(await state(user));
    case "discard":
      await dropBatch(user, String(b.batchId));
      return json(await state(user));

    case "done":
    case "later":
    case "cancel": {
      const task = must(
        await db().from("tasks").select("*").eq("id", String(b.taskId)).eq("user_id", user.id).maybeSingle(),
      ) as Task | null;
      if (!task) return json({ error: "Görev bulunamadı" }, 404);
      await cancelForTask(task.id);
      if (b.action === "done") {
        const nowISO = new Date().toISOString();
        must(await db().from("tasks").update({ status: "done", done_at: nowISO }).eq("id", task.id));
        if (task.google_event_id)
          await patchEvent(user, task.google_event_id, { title: `✅ ${task.title}` }).catch(console.error);
      } else {
        if (task.google_event_id) await deleteEvent(user, task.google_event_id);
        must(
          await db()
            .from("tasks")
            .update(
              b.action === "later"
                ? { status: "inbox", scheduled_start: null, scheduled_end: null, google_event_id: null }
                : { status: "skipped", google_event_id: null },
            )
            .eq("id", task.id),
        );
      }
      return json(await state(user));
    }

    case "timer_start":
      await startTimer(user, { taskId: b.taskId || null, label: b.text, source: "panel" });
      return json(await state(user));
    case "timer_stop":
      await stopTimer(user);
      return json(await state(user));

    case "settings": {
      const s = b.settings ?? {};
      const patch: Record<string, string | number> = {};
      for (const k of ["morning_time", "evening_time", "work_start", "work_end"] as const) {
        const v = s[k];
        if (v !== undefined) {
          if (!isValidHM(v)) return json({ error: `Saat biçimi hatalı: ${v}` }, 400);
          patch[k] = v;
        }
      }
      if (s.checkin_minutes !== undefined) patch.checkin_minutes = Math.min(Math.max(Number(s.checkin_minutes) || 25, 10), 90);
      if (s.display_name !== undefined) patch.display_name = String(s.display_name).trim().slice(0, 30) || "Zeynep";
      if (s.daily_goal_minutes !== undefined) patch.daily_goal_minutes = Math.min(Math.max(Math.round(Number(s.daily_goal_minutes) || 0), 30), 16 * 60);
      if (s.weekly_goal_minutes !== undefined) patch.weekly_goal_minutes = Math.min(Math.max(Math.round(Number(s.weekly_goal_minutes) || 0), 60), 100 * 60);
      const patchNull: Record<string, string | null> = {};
      if (s.exam_date !== undefined) {
        if (s.exam_date && !/^\d{4}-\d{2}-\d{2}$/.test(s.exam_date)) return json({ error: "Sınav tarihi hatalı" }, 400);
        patchNull.exam_date = s.exam_date || null;
      }
      if (Object.keys(patchNull).length) must(await db().from("users").update(patchNull).eq("id", user.id));
      must(await db().from("users").update(patch).eq("id", user.id));
      const fresh = await getUserById(user.id);
      if (patch.morning_time) await resetDaily(fresh, "morning");
      if (patch.evening_time) await resetDaily(fresh, "evening");
      return json(await state(fresh));
    }
  }
  return json({ error: "Bilinmeyen işlem" }, 400);
}
