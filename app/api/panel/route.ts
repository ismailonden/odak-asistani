import { DateTime } from "luxon";
import { parseTasks } from "@/lib/claude";
import { config } from "@/lib/config";
import { db, getUserById, must } from "@/lib/db";
import { env } from "@/lib/env";
import { connectLink, deleteEvent, patchEvent } from "@/lib/google";
import { buildProposal, commitBatch, dropAllProposed, dropBatch } from "@/lib/planner";
import { chat, history, note } from "@/lib/assistant";
import { aiEnabled } from "@/lib/gemini";
import { cancelForTask, resetDaily } from "@/lib/reminders";
import { sessionUser } from "@/lib/session";
import { isValidHM, iso } from "@/lib/time";
import { activeEntry, dayStart, startTimer, stopTimer, totals, weekStart } from "@/lib/timer";
import type { Task, User } from "@/lib/types";
import crypto from "node:crypto";
import { hashPassword, normalizeLogin } from "@/lib/password";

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

/** Telegram'a bağlanmamış web hesabı için t.me/BOT?start=KOD bağlantısı (24 saat geçerli) */
async function linkUrl(user: User, bot: string | undefined): Promise<string | null> {
  if (user.telegram_chat_id || !bot) return null;
  let code = user.link_code;
  if (!code || !user.link_expires || Date.parse(user.link_expires) < Date.now() + 3_600_000) {
    code = crypto.randomBytes(12).toString("base64url");
    must(
      await db()
        .from("users")
        .update({ link_code: code, link_expires: new Date(Date.now() + 24 * 3_600_000).toISOString() })
        .eq("id", user.id),
    );
  }
  return `https://t.me/${bot}?start=${code}`;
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
  const [active, today, week, ai] = await Promise.all([
    activeEntry(user),
    totals(user, dayStart(user)),
    totals(user, weekStart(user)),
    aiEnabled(),
  ]);
  // Son 7 günün günlük çalışma süreleri (Raporlar)
  const since = now.minus({ days: 6 }).startOf("day");
  const recent = must(
    await db().from("time_entries").select("started_at,ended_at").eq("user_id", user.id).gte("started_at", iso(since)),
  ) as { started_at: string; ended_at: string | null }[];
  const days7 = Array.from({ length: 7 }, (_, i) => ({ date: since.plus({ days: i }).toISODate()!, minutes: 0 }));
  for (const e of recent) {
    const d = DateTime.fromISO(e.started_at).setZone(user.tz).toISODate();
    const slot = days7.find((x) => x.date === d);
    if (slot) slot.minutes += (Date.parse(e.ended_at ?? new Date().toISOString()) - Date.parse(e.started_at)) / 60_000;
  }
  const chatLog = ai ? (await history(user)).filter((m) => !m.content.startsWith("(Sistem notu")) : [];
  return {
    timer: {
      active,
      today: Math.round(today.total),
      week: Math.round(week.total),
      byTask: week.byTask.map((t) => ({ ...t, minutes: Math.round(t.minutes) })),
      days7: days7.map((d) => ({ ...d, minutes: Math.round(d.minutes) })),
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
      login_name: user.login_name,
      has_password: Boolean(user.password_hash),
    },
    telegram: { linked: Boolean(user.telegram_chat_id), linkUrl: await linkUrl(user, cfg.bot_username) },
    google: {
      available: env.hasGoogle,
      connected: Boolean(user.google_refresh_token),
      connectUrl: env.hasGoogle ? connectLink(user.id) : null,
    },
    bot: cfg.bot_username ?? null,
    ai,
    chat: chatLog.map((m) => ({ role: m.role, text: m.content.replace(/\n\[Önerilen plan:[\s\S]*\]$/, ""), at: m.created_at })),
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
    login_name?: string;
    password?: string;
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
    case "chat": {
      const text = String(b.text ?? "").trim().slice(0, 2000);
      if (!text) return json({ error: "Mesaj boş." }, 400);
      if (!(await aiEnabled())) return json({ error: "Yapay zeka asistanı henüz bağlı değil (kurulum sayfası, 3. bölüm)." }, 400);
      try {
        const res = await chat(user, text);
        let proposal = null;
        if (res.plan) {
          await dropAllProposed(user);
          const p = await buildProposal(user, res.plan.items, res.plan.day);
          proposal = { batchId: p.batchId, label: p.label, placed: p.placed, unplaced: p.unplaced };
        }
        return json({ ...(await state(user)), proposal });
      } catch (e) {
        console.error("Asistan hatası", e);
        const busy = (e as { status?: number }).status === 429;
        return json({ error: busy ? "Yapay zeka kotası şu an dolu, birkaç dakika sonra tekrar dene." : "Asistana şu an ulaşılamadı, biraz sonra tekrar dene." }, 503);
      }
    }
    case "commit":
      if ((await commitBatch(user, String(b.batchId))).length) await note(user, "Kullanıcı önerilen planı onayladı, plan takvime eklendi.");
      return json(await state(user));
    case "discard":
      await dropBatch(user, String(b.batchId));
      await note(user, "Kullanıcı önerilen planı reddetti.");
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
      if (s.login_name && s.login_name.trim().toLocaleLowerCase("tr") !== user.login_name) {
        const name = normalizeLogin(s.login_name);
        if (!name) return json({ error: "Kullanıcı adı 3–30 karakter olmalı; harf, rakam, nokta, tire kullanılabilir." }, 400);
        const taken = must(await db().from("users").select("id").eq("login_name", name).neq("id", user.id).maybeSingle());
        if (taken) return json({ error: "Bu kullanıcı adı alınmış." }, 409);
        patch.login_name = name;
      }
      if (s.password) {
        if (s.password.length < 6) return json({ error: "Şifre en az 6 karakter olmalı." }, 400);
        if (!patch.login_name && !user.login_name) return json({ error: "Şifreyle birlikte bir kullanıcı adı da belirleyin." }, 400);
        patch.password_hash = hashPassword(s.password);
      }
      if (Object.keys(patchNull).length) must(await db().from("users").update(patchNull).eq("id", user.id));
      if (Object.keys(patch).length) must(await db().from("users").update(patch).eq("id", user.id));
      const fresh = await getUserById(user.id);
      if (patch.morning_time) await resetDaily(fresh, "morning");
      if (patch.evening_time) await resetDaily(fresh, "evening");
      return json(await state(fresh));
    }
  }
  return json({ error: "Bilinmeyen işlem" }, 400);
}
