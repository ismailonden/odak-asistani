import { config } from "@/lib/config";
import { db, must } from "@/lib/db";
import { sendMessage, kb } from "@/lib/telegram";
import { activeEntry, currentTask, dayStart, fmtDur, startTimer, stopTimer, totals } from "@/lib/timer";
import type { User } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * iPhone Kısayolu uç noktası: /api/kisayol?k=KİŞİSEL_ANAHTAR[&islem=ac|kapat]
 * İşlem verilmezse aç/kapa yapar. Sonucu düz metin döner (Kısayol ekranda gösterir)
 * ve Telegram'a yazar, böylece saat titreşir.
 */
async function handle(req: Request) {
  await config();
  const url = new URL(req.url);
  const key = url.searchParams.get("k") ?? "";
  if (key.length < 16) return text("Geçersiz kısayol bağlantısı.", 401);
  const user = must(await db().from("users").select("*").eq("shortcut_key", key).maybeSingle()) as User | null;
  if (!user) return text("Geçersiz kısayol bağlantısı.", 401);

  const op = url.searchParams.get("islem") ?? "";
  const active = await activeEntry(user);

  // Arkaya Dokunma bazen kısayolu art arda iki kez çalıştırır; aç/kapa birbirini
  // iptal etmesin diye son değişiklikten sonraki 8 saniyedeki tekrarları yok say.
  if (!op) {
    const last = must(
      await db().from("time_entries").select("started_at,ended_at").eq("user_id", user.id).order("started_at", { ascending: false }).limit(1),
    ) as { started_at: string; ended_at: string | null }[];
    if (last[0]) {
      const changed = Math.max(Date.parse(last[0].started_at), last[0].ended_at ? Date.parse(last[0].ended_at) : 0);
      if (Date.now() - changed < 8000) {
        return text(active ? `⏱️ Çalışıyor: ${active.label}` : "⏹️ Kronometre durdu.");
      }
    }
  }

  const stop = op === "kapat" || (op !== "ac" && active);

  if (stop) {
    const res = await stopTimer(user);
    if (!res) return text("Açık kronometre yok.");
    const today = await totals(user, dayStart(user));
    const msg = `⏹️ ${res.entry.label}: ${fmtDur(res.minutes)}\nBugün toplam: ${fmtDur(today.total)}`;
    await sendMessage(user.telegram_chat_id, msg).catch(console.error);
    return text(msg);
  }
  const task = await currentTask(user);
  const { entry } = await startTimer(user, { taskId: task?.id ?? null, source: "kisayol" });
  const msg = `⏱️ Başladı: ${entry.label}`;
  await sendMessage(user.telegram_chat_id, msg, kb.running(entry.task_id)).catch(console.error);
  return text(msg);
}

const text = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

export const GET = handle;
export const POST = handle;
