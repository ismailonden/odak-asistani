import { db, getUserById, must } from "./db";
import { ensureDaily } from "./reminders";
import { getTask, inboxTasks, listText, todayTasks } from "./tasks";
import { kb, sendMessage } from "./telegram";
import { fmtHM } from "./time";
import { activeEntry, fmtDur } from "./timer";
import { remember } from "./assistant";
import { aiEnabled } from "./gemini";
import type { Reminder } from "./types";

/**
 * Tek bir hatırlatmayı gönderir. Mesajlar saat ekranı için kısa tutulur:
 * ilk satır emoji + tek bakışta okunacak bilgi.
 * Görev durumu artık uygun değilse (ör. başlandıysa dürtme) 'cancelled' döner.
 */
export async function deliver(r: Reminder): Promise<"sent" | "cancelled"> {
  const user = await getUserById(r.user_id);
  const chat = user.telegram_chat_id;
  if (!chat) return "cancelled"; // Telegram'ı bağlanmamış, sadece web hesabı

  if (r.kind === "morning") {
    const today = await todayTasks(user);
    const inbox = await inboxTasks(user);
    const ai = await aiEnabled();
    let text = ai
      ? `☀️ Günaydın ${user.display_name || "Zeynep"}! Bugünü birlikte planlayalım:\n1. Kaçta başlamayı düşünüyorsun?\n2. Bugün kaç saat ders çalışacaksın? (hedef ${Math.round((user.daily_goal_minutes / 60) * 10) / 10} saat)\n3. Hangi konular ve günlük işler var?\nHadi, TUS'u başaracaksın! 💪`
      : `☀️ Günaydın ${user.display_name || "Zeynep"}! Bugünkü hedef ${Math.round((user.daily_goal_minutes / 60) * 10) / 10} saat. Çalışacağın konuları tek mesajda yaz, takvime yerleştireyim.\nHadi, TUS'u başaracaksın! 💪`;
    if (today.length) text += `\n\nZaten planlı:\n${listText(user, today)}`;
    if (inbox.length) text += `\n\nBekleyenler: ${inbox.map((t) => t.title).join(", ")}`;
    await sendMessage(chat, text);
    if (ai) await remember(user, "model", text).catch(console.error);
    await ensureDaily(user, ["morning"]); // yarının sabahı
    return "sent";
  }

  if (r.kind === "evening") {
    const today = await todayTasks(user);
    const done = today.filter((t) => t.status === "done").length;
    const open = today.filter((t) => t.status !== "done").length + (await inboxTasks(user)).length;
    let text = `🌙 Günün özeti: ${done} iş bitti.`;
    text += done > 0 ? " Bu gerçek bir ilerleme. 👏" : " Bazı günler böyle geçer, yarın yeni bir sayfa.";
    if (open) {
      text += `\n\n${open} iş kaldı. İstersen yarına yerleştireyim.`;
      await sendMessage(chat, text, [[{ text: "📅 Kalanları yarına planla", callback_data: "carry:all" }]]);
    } else {
      await sendMessage(chat, text);
    }
    await ensureDaily(user, ["evening"]);
    return "sent";
  }

  if (r.kind === "timer") {
    const active = await activeEntry(user);
    if (!active || active.id !== Number(r.payload?.entry)) return "cancelled";
    const n = Number(r.payload?.n ?? 0);
    const text = r.payload?.stale
      ? `⏱️ ${active.label}: ${fmtDur(n)} oldu.\nHala çalışıyor musun? Unuttuysan durdur.`
      : `⏱️ ${active.label} · ${fmtDur(n)}\nOdaktaysan devam. Dağıldıysan sorun değil, geri dön.`;
    await sendMessage(chat, text, kb.running(active.task_id));
    return "sent";
  }

  if (!r.task_id) return "cancelled";
  const task = await getTask(user, r.task_id);
  if (!task) return "cancelled";
  const first = task.first_step ? `\nİlk adım: ${task.first_step}` : "";

  switch (r.kind) {
    case "prep":
      if (task.status !== "scheduled") return "cancelled";
      await sendMessage(chat, `⏳ 10 dk sonra: ${task.title}\nElindekini toparlamaya başla.${first}`);
      return "sent";

    case "start":
      if (task.status !== "scheduled") return "cancelled";
      await sendMessage(chat, `▶️ ŞİMDİ: ${task.title}${first}\n(${fmtHM(task.scheduled_start!, user.tz)}–${fmtHM(task.scheduled_end!, user.tz)})`, kb.start(task.id));
      return "sent";

    case "nudge": {
      if (task.status !== "scheduled") return "cancelled";
      const n = Number(r.payload?.n ?? 1);
      const text =
        n === 1
          ? `👋 ${task.title} seni bekliyor.\nSadece 5 dakika dene, sonra bırakabilirsin.`
          : `🧩 ${task.title} zor mu geliyor?\nParçalayalım, ilk adımı küçültelim.`;
      await sendMessage(chat, text, kb.start(task.id));
      return "sent";
    }

    case "checkin":
      if (task.status !== "started") return "cancelled";
      await sendMessage(chat, `🔎 ${task.title}\nHala bunun üzerinde misin? Dağıldıysan sorun değil, geri dön.`, kb.checkin(task.id));
      return "sent";

    case "end":
      if (task.status !== "scheduled" && task.status !== "started") return "cancelled";
      await sendMessage(chat, `⏹️ Süre doldu: ${task.title}\nBitti mi?`, kb.end(task.id));
      return "sent";
  }
  return "cancelled";
}

export async function markResult(id: number, status: "sent" | "cancelled") {
  must(
    await db()
      .from("reminders")
      .update({ status, sent_at: status === "sent" ? new Date().toISOString() : null })
      .eq("id", id),
  );
}

/** Gönderim hatası: 3 denemeye kadar 5 sn sonra yeniden dene */
export async function markFailure(r: Reminder) {
  const retry = r.attempt < 3;
  must(
    await db()
      .from("reminders")
      .update(retry ? { status: "pending", fire_at: new Date(Date.now() + 5000).toISOString() } : { status: "failed" })
      .eq("id", r.id),
  );
}
