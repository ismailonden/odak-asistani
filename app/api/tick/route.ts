import { db } from "@/lib/db";
import { deliver, markFailure, markResult } from "@/lib/deliver";
import { config, ensureWebhook } from "@/lib/config";
import type { Reminder } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// Supabase pg_cron her 10 sn'de bir çağırır. Önümüzdeki 12 sn'de vadesi gelenleri
// sahiplenir, her birini tam saniyesine kadar bekleyip gönderir.
// Böylece gecikme ~1 sn mertebesinde kalır (tick aralığından bağımsız).
const HORIZON_SECONDS = 12;

const sleepUntil = (isoTime: string) => {
  const ms = Date.parse(isoTime) - Date.now();
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
};

async function tick(req: Request) {
  const { tick_secret } = await config();
  if (req.headers.get("authorization") !== `Bearer ${tick_secret}`) {
    return new Response("unauthorized", { status: 401 });
  }
  // İlk tick'te (ve adres değişince) Telegram webhook'unu kendiliğinden kurar
  await ensureWebhook().catch((e) => console.error("webhook", e));
  const { data, error } = await db().rpc("claim_due_reminders", { p_horizon_seconds: HORIZON_SECONDS, p_limit: 100 });
  if (error) return Response.json({ ok: false, error: error.message }, { status: 500 });
  const due = (data ?? []) as Reminder[];

  const results = await Promise.all(
    due.map(async (r) => {
      await sleepUntil(r.fire_at);
      try {
        const status = await deliver(r);
        await markResult(r.id, status);
        return status;
      } catch (e) {
        console.error("Gönderim hatası", r.id, e);
        await markFailure(r);
        return "failed";
      }
    }),
  );
  return Response.json({ ok: true, processed: results.length, results });
}

export const POST = tick;
export const GET = tick;
