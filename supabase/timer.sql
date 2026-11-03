-- Odak Asistanı — kronometre (schema.sql'den sonra bir kez çalıştırın)

create table if not exists time_entries (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  task_id uuid references tasks(id) on delete set null,
  label text not null,
  source text not null default 'telegram',   -- telegram | kisayol | panel
  started_at timestamptz not null default now(),
  ended_at timestamptz
);
create index if not exists time_entries_user_time on time_entries(user_id, started_at);
-- Kullanıcı başına aynı anda tek açık kronometre
create unique index if not exists time_entries_one_active on time_entries(user_id) where ended_at is null;
alter table time_entries enable row level security;

-- iPhone kısayolu için kişisel anahtar
alter table users add column if not exists shortcut_key text unique default encode(gen_random_bytes(12), 'hex');

-- Kronometre bildirimleri için yeni hatırlatma türü
alter table reminders drop constraint if exists reminders_kind_check;
alter table reminders add constraint reminders_kind_check
  check (kind in ('prep','start','nudge','checkin','end','morning','evening','timer'));

select count(*) as kullanici, count(shortcut_key) as anahtarli from users;

-- TUS hedefleri (tek kullanıcı: Zeynep)
alter table users add column if not exists display_name text not null default 'Zeynep';
alter table users add column if not exists daily_goal_minutes int not null default 360;
alter table users add column if not exists weekly_goal_minutes int not null default 2100;
alter table users add column if not exists exam_date date;
