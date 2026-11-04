export type User = {
  id: string;
  telegram_chat_id: number | null;
  tz: string;
  google_refresh_token: string | null;
  calendar_id: string;
  morning_time: string; // "08:30:00"
  evening_time: string;
  work_start: string;
  work_end: string;
  checkin_minutes: number;
  shortcut_key: string | null;
  display_name: string;
  daily_goal_minutes: number;
  weekly_goal_minutes: number;
  exam_date: string | null;
  login_name: string | null;
  password_hash: string | null;
  link_code: string | null;
  link_expires: string | null;
};

export type TaskStatus = "proposed" | "scheduled" | "started" | "done" | "inbox" | "skipped";

export type Task = {
  id: string;
  user_id: string;
  batch_id: string | null;
  title: string;
  est_minutes: number;
  priority: number;
  first_step: string | null;
  status: TaskStatus;
  scheduled_start: string | null;
  scheduled_end: string | null;
  google_event_id: string | null;
  started_at: string | null;
  done_at: string | null;
  created_at: string;
  kind: TaskKind;
};

export type TaskKind = "calisma" | "gunluk";

export type ReminderKind = "prep" | "start" | "nudge" | "checkin" | "end" | "morning" | "evening" | "timer";

export type Reminder = {
  id: number;
  user_id: string;
  task_id: string | null;
  kind: ReminderKind;
  fire_at: string;
  status: string;
  attempt: number;
  payload: Record<string, unknown>;
};

export type ParsedTask = {
  title: string;
  est_minutes: number;
  priority: number;
  first_step: string;
  start?: string | null; // "HH:MM": kullanıcının istediği başlama saati
  kind?: TaskKind;
};

export type TimeEntry = {
  id: number;
  user_id: string;
  task_id: string | null;
  label: string;
  source: string;
  started_at: string;
  ended_at: string | null;
};
