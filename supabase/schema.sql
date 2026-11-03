-- Odak Asistanı — Supabase şeması
-- Supabase > SQL Editor'de bir kez çalıştırın.

create extension if not exists pgcrypto;

-- Kullanıcılar (Telegram sohbeti = kullanıcı)
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  telegram_chat_id bigint unique not null,
  tz text not null default 'Europe/Istanbul',
  google_refresh_token text,
  calendar_id text not null default 'primary',
  morning_time time not null default '08:30',
  evening_time time not null default '21:00',
  work_start time not null default '09:00',
  work_end time not null default '19:00',
  checkin_minutes int not null default 25,
  created_at timestamptz not null default now()
);

-- Görevler
create table if not exists tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  batch_id uuid,                       -- aynı plan önerisindeki görevler
  title text not null,
  est_minutes int not null default 25,
  priority int not null default 2,     -- 1 acil, 2 normal, 3 düşük
  first_step text,                     -- 5 dk'lık somut başlangıç adımı
  status text not null default 'proposed'
    check (status in ('proposed','scheduled','started','done','inbox','skipped')),
  scheduled_start timestamptz,
  scheduled_end timestamptz,
  google_event_id text,
  started_at timestamptz,
  done_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists tasks_user_status on tasks(user_id, status);
create index if not exists tasks_batch on tasks(batch_id);

-- Hatırlatmalar: saate giden her bildirim bir satır
create table if not exists reminders (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  task_id uuid references tasks(id) on delete cascade,
  kind text not null
    check (kind in ('prep','start','nudge','checkin','end','morning','evening')),
  fire_at timestamptz not null,
  status text not null default 'pending'
    check (status in ('pending','sending','sent','cancelled','failed')),
  attempt int not null default 0,
  payload jsonb not null default '{}'::jsonb,
  claimed_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists reminders_due on reminders(fire_at) where status = 'pending';

-- Tablolar yalnızca sunucu (service role) tarafından okunur/yazılır
alter table users enable row level security;
alter table tasks enable row level security;
alter table reminders enable row level security;

-- Vadesi gelen (veya önümüzdeki N saniyede gelecek) hatırlatmaları
-- çift gönderim olmadan "sahiplenir". Eşzamanlı tick'ler birbirini engellemez.
create or replace function claim_due_reminders(p_horizon_seconds int default 12, p_limit int default 100)
returns setof reminders
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Takılı kalmış (2 dk'dan uzun 'sending') kayıtları geri al
  update reminders set status = 'pending'
   where status = 'sending' and claimed_at < now() - interval '2 minutes';

  return query
  update reminders r
     set status = 'sending', claimed_at = now(), attempt = r.attempt + 1
   where r.id in (
     select id from reminders
      where status = 'pending'
        and fire_at <= now() + make_interval(secs => p_horizon_seconds)
      order by fire_at
      limit p_limit
      for update skip locked)
  returning r.*;
end $$;

revoke all on function claim_due_reminders(int, int) from public, anon, authenticated;

-- Gizli anahtarlar burada üretilir; kimse elle kopyalamaz.
create table if not exists app_config (key text primary key, value text not null);
alter table app_config enable row level security;
insert into app_config (key, value) values
  ('tick_secret', encode(gen_random_bytes(32), 'hex')),
  ('webhook_secret', encode(gen_random_bytes(32), 'hex'))
on conflict (key) do nothing;
