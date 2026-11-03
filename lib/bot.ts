import { DateTime } from "luxon";
import { parseTasks, splitTask } from "./claude";
import { db, getOrCreateUser, getUserByChat, must } from "./db";
import { env } from "./env";
import { connectLink, deleteEvent, patchEvent } from "./google";
import { buildProposal, commitBatch, dropBatch, proposalText, toParsed } from "./planner";
import { addReminders, cancelForTask, ensureDaily, resetDaily, scheduleCheckins } from "./reminders";
import { getTask, inboxTasks, listText, todayTasks, updateTask } from "./tasks";
import { answerCallback, clearButtons, kb, sendMessage, sendTyping } from "./telegram";
import { makeToken } from "./session";
import { fmtHM, iso, isValidHM } from "./time";
import type { Task, User } from "./types";

type TgUpdate = {
  message?: { chat: { id: number }; text?: string };
  callback_query?: { id: string; data?: string; message?: { chat: { id: number }; message_id: number } };
};

const HELP = `Nasıl kullanılır:
• Aklındaki işleri tek mesajda yaz ("raporu bitir, bankayı ara, 2 saat makale"). Ben parçalayıp boşluklara yerleştiririm.
• /panel – web kontrol paneline giriş linki
• /bugun – bugünün planı
• /simdi – şu an ne yapmalıyım?
• /google – Google Takvim'i bağla
• /sabah 08:30 – sabah planlama saati
• /aksam 21:00 – akşam özeti saati
• /mesai 09:00-19:00 – plan yapılacak saat aralığı`;

function allowed(chatId: number): boolean {
  const list = env.allowedChatIds;
  return list.length === 0 || list.includes(chatId);
}

export async function handleUpdate(u: TgUpdate) {
  if (u.callback_query) return handleCallback(u.callback_query);
  const msg = u.message;
  if (!msg?.text) return;
  const chatId = msg.chat.id;
  if (!allowed(chatId)) {
    await sendMessage(chatId, `Bu bot şimdilik özel kullanımda. Sohbet kimliğin: ${chatId}`);
    return;
  }
  const text = msg.text.trim();
  const { user, created } = await getOrCreateUser(chatId);
  const [cmd, ...rest] = text.split(/\s+/);
  const arg = rest.join(" ");

  switch (cmd.toLowerCase().replace(/@.*/, "")) {
    case "/start":
      await ensureDaily(user);
      await sendMessage(
        chatId,
        `${created ? "Merhaba! 👋 " : ""}Ben odak asistanın. İşleri takvime yerleştirir, zamanı gelince saatine "şimdi başla" diye yazarım.\n\n${HELP}`,
        user.google_refresh_token || !env.hasGoogle ? undefined : [[{ text: "📅 Google Takvim'i bağla", url: connectLink(user.id) }]],
      );
      return;
    case "/panel": {
      const link = `${env.appUrl}/api/auth?t=${makeToken(user.id, 15, "login")}`;
      await sendMessage(chatId, "🖥️ Kontrol paneli için dokun. Link 15 dakika geçerli ve sadece senin için.", [
        [{ text: "Paneli aç", url: link }],
      ]);
      return;
    }
    case "/yardim":
    case "/help":
      await sendMessage(chatId, HELP);
      return;
    case "/google":
      if (!env.hasGoogle) {
        await sendMessage(chatId, "Google Takvim bağlantısı henüz yapılandırılmadı. Planlar yine çalışır, sadece toplantıların hesaba katılmaz.");
        return;
      }
      await sendMessage(chatId, "Google Takvim bağlantısı için dokun:", [[{ text: "📅 Bağla", url: connectLink(user.id) }]]);
      return;
    case "/bugun": {
      const tasks = await todayTasks(user);
      await sendMessage(chatId, tasks.length ? `📋 Bugün:\n${listText(user, tasks)}` : "Bugün için planlı iş yok. Aklındakileri yaz, yerleştireyim.");
      return;
    }
    case "/simdi":
      await whatNow(user);
      return;
    case "/sabah":
    case "/aksam": {
      if (!isValidHM(arg)) {
        await sendMessage(chatId, `Saat biçimi: ${cmd} 08:30`);
        return;
      }
      const kind = cmd === "/sabah" ? "morning" : "evening";
      must(await db().from("users").update({ [`${kind}_time`]: arg }).eq("id", user.id));
      await resetDaily({ ...user, [`${kind}_time`]: arg }, kind);
      await sendMessage(chatId, `Tamam, ${kind === "morning" ? "sabah planı" : "akşam özeti"} her gün ${arg}'de.`);
      return;
    }
    case "/mesai": {
      const m = arg.match(/^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/);
      if (!m || !isValidHM(m[1]) || !isValidHM(m[2])) {
        await sendMessage(chatId, "Biçim: /mesai 09:00-19:00");
        return;
      }
      must(await db().from("users").update({ work_start: m[1], work_end: m[2] }).eq("id", user.id));
      await sendMessage(chatId, `Planları ${m[1]}–${m[2]} arasına yerleştireceğim.`);
      return;
    }
  }

  if (text.startsWith("/")) {
    await sendMessage(chatId, HELP);
    return;
  }

  // Serbest metin → görevlere ayır → plan öner
  await sendTyping(chatId);
  const nowLocal = DateTime.now().setZone(user.tz).toFormat("cccc dd LLLL yyyy HH:mm", { locale: "tr" });
  const { tasks, note } = await parseTasks(text, nowLocal);
  if (!tasks.length) {
    await sendMessage(chatId, "Bu mesajda yapılacak bir iş bulamadım. İşleri virgülle ayırarak yazabilirsin.");
    return;
  }
  const p = await buildProposal(user, tasks);
  if (!p.placed.length) {
    await sendMessage(chatId, `${p.label} için boş yer kalmadı. Yarına kurmamı ister misin?`);
    const again = await buildProposal(user, tasks, "tomorrow");
    if (again.placed.length) await sendMessage(chatId, proposalText(user, again), kb.proposal(again.batchId));
    return;
  }
  const extra = user.google_refresh_token ? note : `${note}\n(Google Takvim bağlı değil; /google ile bağlarsan toplantılarını da hesaba katarım.)`;
  await sendMessage(chatId, proposalText(user, p, extra.trim()), kb.proposal(p.batchId));
}

async function whatNow(user: User) {
  const now = Date.now();
  const tasks = await todayTasks(user);
  const current = tasks.find(
    (t) => t.status !== "done" && Date.parse(t.scheduled_start!) <= now && Date.parse(t.scheduled_end!) > now,
  );
  const next = tasks.find((t) => t.status === "scheduled" && Date.parse(t.scheduled_start!) > now);
  if (current) {
    await sendMessage(
      user.telegram_chat_id,
      `🎯 Şu an: ${current.title}${current.first_step ? `\nİlk adım: ${current.first_step}` : ""}`,
      current.status === "started" ? kb.checkin(current.id) : kb.start(current.id),
    );
  } else if (next) {
    await sendMessage(user.telegram_chat_id, `☕ Şu an boşsun. Sıradaki ${fmtHM(next.scheduled_start!, user.tz)}: ${next.title}`);
  } else {
    await sendMessage(user.telegram_chat_id, "Bugün için sırada iş yok. Yeni bir şey eklemek istersen yaz.");
  }
}

async function handleCallback(q: NonNullable<TgUpdate["callback_query"]>) {
  const chatId = q.message?.chat.id;
  if (!chatId || !q.data) return answerCallback(q.id);
  const user = await getUserByChat(chatId);
  if (!user) return answerCallback(q.id, "Önce /start yaz");
  const [action, id] = q.data.split(":");
  await answerCallback(q.id);
  if (q.message) await clearButtons(chatId, q.message.message_id);

  // ---- Plan önerisi butonları ----
  if (action === "commit") {
    const tasks = await commitBatch(user, id);
    await sendMessage(chatId, tasks.length ? `✅ ${tasks.length} iş takvimde. Zamanı gelince saatine yazacağım.` : "Bu öneri zaten işlenmiş.");
    return;
  }
  if (action === "cancel") {
    await dropBatch(user, id);
    await sendMessage(chatId, "Tamam, vazgeçtim.");
    return;
  }
  if (action === "tomorrow") {
    const items = await dropBatch(user, id);
    if (!items.length) return;
    const p = await buildProposal(user, items, "tomorrow");
    await sendMessage(chatId, proposalText(user, p), kb.proposal(p.batchId));
    return;
  }
  if (action === "carry") {
    const open = (await todayTasks(user)).filter((t) => t.status !== "done");
    const all = [...open, ...(await inboxTasks(user))];
    if (!all.length) return sendMessage(chatId, "Taşınacak iş kalmamış. 🎉");
    for (const t of all) {
      await cancelForTask(t.id);
      await updateTask(t.id, { status: "skipped" });
    }
    const p = await buildProposal(user, all.map(toParsed), "tomorrow");
    await sendMessage(chatId, proposalText(user, p), kb.proposal(p.batchId));
    return;
  }

  // ---- Görev butonları ----
  const task = await getTask(user, id);
  if (!task) return;
  switch (action) {
    case "started":
      if (task.status !== "scheduled") return;
      await updateTask(task.id, { status: "started", started_at: new Date().toISOString() });
      await cancelForTask(task.id, ["prep", "start", "nudge"]);
      await scheduleCheckins(user, task);
      await sendMessage(chatId, `💪 Başladın, en zor kısım buydu. ${user.checkin_minutes} dk sonra yoklarım.`);
      return;

    case "snooze": {
      if (task.status !== "scheduled") return;
      await cancelForTask(task.id, ["prep", "start", "nudge"]);
      const at = DateTime.now().plus({ minutes: 10 });
      await addReminders([
        { user_id: user.id, task_id: task.id, kind: "start", fire_at: iso(at) },
        { user_id: user.id, task_id: task.id, kind: "nudge", fire_at: iso(at.plus({ minutes: 5 })), payload: { n: 1 } },
        { user_id: user.id, task_id: task.id, kind: "nudge", fire_at: iso(at.plus({ minutes: 15 })), payload: { n: 2 } },
      ]);
      await sendMessage(chatId, `⏰ Tamam, ${at.setZone(user.tz).toFormat("HH:mm")}'de tekrar yazarım.`);
      return;
    }

    case "split": {
      await sendTyping(chatId);
      const steps = await splitTask(task.title, task.first_step);
      if (!steps.length) return;
      await updateTask(task.id, { first_step: steps[0] });
      await sendMessage(
        chatId,
        `🧩 ${task.title}\n\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}\n\nSadece 1. adımı yap, gerisini sonra düşünürüz.`,
        task.status === "scheduled" ? kb.start(task.id) : kb.checkin(task.id),
      );
      return;
    }

    case "done":
      await finish(user, task);
      return;

    case "extend": {
      const base = Math.max(Date.now(), Date.parse(task.scheduled_end!));
      const end = new Date(base + 15 * 60_000).toISOString();
      await updateTask(task.id, { scheduled_end: end });
      await cancelForTask(task.id, ["end", "checkin"]);
      await addReminders([{ user_id: user.id, task_id: task.id, kind: "end", fire_at: end }]);
      if (task.google_event_id) await patchEvent(user, task.google_event_id, { endISO: end }).catch(console.error);
      await sendMessage(chatId, `➕ ${fmtHM(end, user.tz)}'e kadar uzattım.`);
      return;
    }

    case "later":
      await cancelForTask(task.id);
      await updateTask(task.id, { status: "inbox", scheduled_start: null, scheduled_end: null, google_event_id: null });
      if (task.google_event_id) await deleteEvent(user, task.google_event_id);
      await sendMessage(chatId, "📥 Bekleyenlere aldım. Akşam özetinde yarına yerleştirmeyi önereceğim.");
      return;
  }
}

async function finish(user: User, task: Task) {
  if (task.status === "done") return;
  const nowISO = new Date().toISOString();
  await updateTask(task.id, { status: "done", done_at: nowISO });
  await cancelForTask(task.id);
  // Erken bittiyse takvimde boşalan zamanı geri ver
  if (task.google_event_id && Date.now() < Date.parse(task.scheduled_end!) && Date.now() > Date.parse(task.scheduled_start!)) {
    await patchEvent(user, task.google_event_id, { endISO: nowISO, title: `✅ ${task.title}` }).catch(console.error);
  }
  const next = (await todayTasks(user)).find((t) => t.status === "scheduled" && Date.parse(t.scheduled_start!) > Date.now());
  await sendMessage(
    user.telegram_chat_id,
    `✅ ${task.title} bitti!${next ? `\nSıradaki ${fmtHM(next.scheduled_start!, user.tz)}: ${next.title}. Arada su iç, biraz kalk.` : "\nBugünlük planlı iş kalmadı. 🎉"}`,
  );
}
