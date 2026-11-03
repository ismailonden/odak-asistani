-- Odak Asistanı — 10 saniyelik zamanlayıcı
-- schema.sql'den SONRA çalıştırın. Sadece aşağıdaki adresi kendi Vercel adresinizle değiştirin.

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule('odak-tick') where exists (select 1 from cron.job where jobname = 'odak-tick');

select cron.schedule(
  'odak-tick',
  '10 seconds',
  $$
  select net.http_post(
    url := 'https://odak-asistani.vercel.app/api/tick',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select value from public.app_config where key = 'tick_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  );
  $$
);

-- Kontrol:   select status, return_message, start_time from cron.job_run_details order by start_time desc limit 10;
-- Durdurma:  select cron.unschedule('odak-tick');
