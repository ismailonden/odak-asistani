import { DateTime } from "luxon";
import { db, must } from "./db";
import { fmtHM, iso } from "./time";
import type { Task, User } from "./types";

export async function getTask(user: User, id: string): Promise<Task | null> {
  return must(await db().from("tasks").select("*").eq("id", id).eq("user_id", user.id).maybeSingle()) as Task | null;
}

export async function updateTask(id: string, patch: Partial<Task>) {
  must(await db().from("tasks").update(patch).eq("id", id));
}

/** Bugün planlı (onaylanmış) görevler */
export async function todayTasks(user: User): Promise<Task[]> {
  const now = DateTime.now().setZone(user.tz);
  return must(
    await db()
      .from("tasks")
      .select("*")
      .eq("user_id", user.id)
      .in("status", ["scheduled", "started", "done"])
      .gte("scheduled_start", iso(now.startOf("day")))
      .lt("scheduled_start", iso(now.endOf("day")))
      .order("scheduled_start"),
  ) as Task[];
}

export async function inboxTasks(user: User): Promise<Task[]> {
  return must(await db().from("tasks").select("*").eq("user_id", user.id).eq("status", "inbox").order("created_at")) as Task[];
}

const ICON: Record<string, string> = { scheduled: "⬜", started: "▶️", done: "✅" };

export function listText(user: User, tasks: Task[]): string {
  return tasks
    .map((t) => `${ICON[t.status] ?? "•"} ${fmtHM(t.scheduled_start!, user.tz)}  ${t.title}`)
    .join("\n");
}
