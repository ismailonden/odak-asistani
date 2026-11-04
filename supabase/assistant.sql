-- Odak Asistanı — yapay zeka planlama asistanı (timer.sql'den sonra bir kez çalıştırın)

-- Sohbet geçmişi (Telegram ve panel aynı geçmişi paylaşır)
create table if not exists chat_messages (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  role text not null check (role in ('user','model')),
  content text not null,
  created_at timestamptz not null default now()
);
create index if not exists chat_messages_user_time on chat_messages(user_id, created_at);
alter table chat_messages enable row level security;

-- Görev türü: çalışma (kronometre ve hedefe sayılır) veya günlük iş
alter table tasks add column if not exists kind text not null default 'calisma';
alter table tasks drop constraint if exists tasks_kind_check;
alter table tasks add constraint tasks_kind_check check (kind in ('calisma','gunluk'));

select (select count(*) from chat_messages) as mesaj, (select count(*) from tasks) as gorev;

-- Web girişi: kullanıcı adı + şifre; Telegram'sız (sadece web) hesap da olabilir
alter table users alter column telegram_chat_id drop not null;
alter table users add column if not exists login_name text unique;
alter table users add column if not exists password_hash text;
-- Web hesabını Telegram'a bağlamak için tek kullanımlık kod (t.me/BOT?start=KOD)
alter table users add column if not exists link_code text unique;
alter table users add column if not exists link_expires timestamptz;
-- İlk şifre: bu zamana kadar, şifresi olmayan hesaba ilk girişte yazılan şifre kaydedilir
alter table users add column if not exists password_setup_until timestamptz;
