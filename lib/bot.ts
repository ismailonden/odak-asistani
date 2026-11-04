import { DateTime } from "luxon";
import { parseTasks, splitTask } from "./claude";
import { db, getOrCreateUser, getUserByChat, must } from "./db";
import { env } from "./env";
import { connectLink, deleteEvent, patchEvent } from "./google";
import { buildProposal, commitBatch, dropAllProposed, dropBatch, proposalText, toParsed } from "./planner";
import { chat, forget, note } from "./assistant";
import { aiEnabled } from "./gemini";
import { addReminders, cancelForTask, ensureDaily, resetDaily } from "./reminders";
import { getTask, inboxTasks, listText, todayTasks, updateTask } from "./tasks";
import { answerCallback, clearButtons, kb, sendMessage, sendTyping } from "./telegram";
import { makeToken } from "./session";
import { fmtHM, iso, isValidHM } from "./time";
import { activeEntry, currentTask, dayStart, fmtDur, startTimer, stopTimer, totals, weekStart } from "./timer";
import type { Task, User } from "./types";

type TgUpdate = {
  message?: { chat: { id: number }; text?: string };
  callback_query?: { id: string; data?: string; message?: { chat: { id: number }; message_id: number } };
};

const HELP = `Nasıl kullanılır:
• Bana normal sohbet eder gibi yaz: bugün ne çalışacağını, günlük işlerini, kaçta başlayacağını. Eksik bilgileri sorup planı birlikte çıkarırız. Motivasyon ya da çalışma tekniği için de yazabilirsin.
• /yeni – sohbeti sıfırla, baştan planla
• /panel – web kontrol paneline giriş linki
• /baslat [iş] – kronometreyi başlat (iş yazmazsan sıradaki iş)
• /bitir – kronometreyi durdur
• /sure – bugünün ve haftanın süre özeti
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

  // Panelden gelen bağlantı: t.me/BOT?start=KOD → web hesabını bu Telegram sohbetine bağla
  const link = text.match(/^\/start\s+([\w-]{8,64})$/);
  if (link) {
    const target = must(
      await db().from("users").select("*").eq("link_code", link[1]).gt("link_expires", new Date().toISOString()).maybeSingle(),
    ) as User | null;
    if (!target) {
      await sendMessage(chatId, "Bu bağlantının süresi dolmuş. Paneldeki \"Telegram'ı bağla\" düğmesine yeniden bas.");
      return;
    }
    const existing = await getUserByChat(chatId);
    if (existing && existing.id !== target.id) {
      await sendMessage(
        chatId,
        `Bu Telegram hesabı zaten başka bir panel hesabına bağlı${existing.login_name ? ` (kullanıcı adı: ${existing.login_name})` : ""}. O hesapla girmek için /panel yaz.`,
      );
      return;
    }
    must(await db().from("users").update({ telegram_chat_id: chatId, link_code: null, link_expires: null }).eq("id", target.id));
    const linked = { ...target, telegram_chat_id: chatId };
    await ensureDaily(linked);
    await sendMessage(chatId, `🔗 Panel hesabın bu sohbete bağlandı. Hatırlatmalar artık buraya gelecek.\n\n${HELP}`);
    return;
  }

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
    case "/baslat": {
      const cur = arg ? null : await currentTask(user);
      const { entry, stopped } = await startTimer(user, { taskId: cur?.id ?? null, label: arg, source: "telegram" });
      const prev = stopped ? `⏹️ ${stopped.entry.label}: ${fmtDur(stopped.minutes)}\n` : "";
      await sendMessage(chatId, `${prev}⏱️ Başladı: ${entry.label}`, kb.running(entry.task_id));
      return;
    }
    case "/bitir": {
      const res = await stopTimer(user);
      await sendMessage(chatId, res ? await stopText(user, res) : "Açık kronometre yok. /baslat ile başlatabilirsin.");
      return;
    }
    case "/sure":
      await sendMessage(chatId, await summaryText(user));
      return;
    case "/yeni":
      await forget(user);
      await dropAllProposed(user);
      await sendMessage(chatId, "🧹 Sohbeti sıfırladım. Bugün kaçta başlıyorsun, neler var?");
      return;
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

  await sendTyping(chatId);

  // Yapay zeka asistanı: sohbetle eksikleri sorar, hazır olunca plan önerir
  if (await aiEnabled()) {
    try {
      const res = await chat(user, text);
      if (!res.plan) {
        await sendMessage(chatId, res.reply);
        return;
      }
      await dropAllProposed(user); // eski, onaylanmamış öneriler kalmasın
      const p = await buildProposal(user, res.plan.items, res.plan.day);
      if (!p.placed.length) {
        await sendMessage(chatId, `${res.reply}\n\n${p.label} için boş yer bulamadım. Saatleri değiştirelim mi?`);
        return;
      }
      await sendMessage(chatId, proposalText(user, p, res.reply), kb.proposal(p.batchId));
      return;
    } catch (e) {
      console.error("Asistan hatası", e);
      const busy = (e as { status?: number }).status === 429;
      await sendMessage(
        chatId,
        busy
          ? "Yapay zeka kotası şu an dolu, birkaç dakika sonra tekrar yaz. Bu arada mesajını basit planlayıcıyla yerleştiriyorum."
          : "Asistana şu an ulaşamadım. Mesajını basit planlayıcıyla yerleştiriyorum.",
      );
    }
  }

  // Yapay zekasız yol: görevlere ayır → plan öner
  const nowLocal = DateTime.now().setZone(user.tz).toFormat("cccc dd LLLL yyyy HH:mm", { locale: "tr" });
  const { tasks, note: tip } = await parseTasks(text, nowLocal);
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
  const extra = user.google_refresh_token ? tip : `${tip}\n(Google Takvim bağlı değil; /google ile bağlarsan toplantılarını da hesaba katarım.)`;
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
    if (tasks.length) await note(user, "Kullanıcı önerilen planı onayladı, plan takvime eklendi.");
    await sendMessage(chatId, tasks.length ? `✅ ${tasks.length} iş takvimde. Zamanı gelince saatine yazacağım.` : "Bu öneri zaten işlenmiş.");
    return;
  }
  if (action === "cancel") {
    await dropBatch(user, id);
    await note(user, "Kullanıcı önerilen planı reddetti.");
    await sendMessage(chatId, "Tamam, vazgeçtim. Neyi değiştirelim?");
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

  // ---- Kronometre butonları ----
  if (action === "tstop") {
    const res = await stopTimer(user);
    if (!res) return sendMessage(chatId, "Kronometre zaten durmuş.");
    const kbd = res.entry.task_id
      ? [[{ text: "✅ İş bitti", callback_data: `done:${res.entry.task_id}` }, { text: "▶️ Devam", callback_data: `tgo:${res.entry.task_id}` }]]
      : undefined;
    await sendMessage(chatId, await stopText(user, res), kbd);
    return;
  }
  if (action === "tgo") {
    const { entry } = await startTimer(user, { taskId: id, source: "telegram" });
    await sendMessage(chatId, `⏱️ Devam: ${entry.label}`, kb.running(entry.task_id));
    return;
  }

  // ---- Görev butonları ----
  const task = await getTask(user, id);
  if (!task) return;
  switch (action) {
    case "started":
      if (task.status !== "scheduled") return;
      if (task.kind === "gunluk") {
        // Günlük işler kronometreye ve çalışma hedefine sayılmaz
        await cancelForTask(task.id, ["prep", "start", "nudge"]);
        await updateTask(task.id, { status: "started", started_at: new Date().toISOString() });
        await sendMessage(chatId, `👍 Kolay gelsin: ${task.title}`, kb.checkin(task.id));
        return;
      }
      await startTimer(user, { taskId: task.id, source: "telegram" });
      await sendMessage(
        chatId,
        `💪 Başladın, en zor kısım buydu.\n⏱️ Kronometre çalışıyor; ${user.checkin_minutes} dk'da bir saatine yazarım.`,
        kb.running(task.id),
      );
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
      if ((await activeEntry(user))?.task_id === task.id) await stopTimer(user);
      await cancelForTask(task.id);
      await updateTask(task.id, { status: "inbox", scheduled_start: null, scheduled_end: null, google_event_id: null });
      if (task.google_event_id) await deleteEvent(user, task.google_event_id);
      await sendMessage(chatId, "📥 Bekleyenlere aldım. Akşam özetinde yarına yerleştirmeyi önereceğim.");
      return;
  }
}

async function finish(user: User, task: Task) {
  if (task.status === "done") return;
  const active = await activeEntry(user);
  const timed = active?.task_id === task.id ? await stopTimer(user) : null;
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
    `✅ ${task.title} bitti!${timed ? ` ⏱️ ${fmtDur(timed.minutes)} çalıştın.` : ""}${next ? `\nSıradaki ${fmtHM(next.scheduled_start!, user.tz)}: ${next.title}. Arada su iç, biraz kalk.` : "\nBugünlük planlı iş kalmadı. 🎉"}`,
  );
}

export function motto(user: User) {
  return `Hadi ${user.display_name || "Zeynep"}, TUS'u başaracaksın! 💪`;
}

async function goalLine(user: User) {
  const today = await totals(user, dayStart(user));
  const week = await totals(user, weekStart(user));
  const left = Math.max(0, user.weekly_goal_minutes - week.total);
  return `Bugün ${fmtDur(today.total)} / ${fmtDur(user.daily_goal_minutes)} · Hafta ${fmtDur(week.total)} / ${fmtDur(user.weekly_goal_minutes)}${left ? ` (kalan ${fmtDur(left)})` : " ✅"}`;
}

async function stopText(user: User, res: { entry: { label: string }; minutes: number }) {
  return `⏹️ ${res.entry.label}: ${fmtDur(res.minutes)}\n${await goalLine(user)}\n${motto(user)}`;
}

async function summaryText(user: User) {
  const today = await totals(user, dayStart(user));
  const week = await totals(user, weekStart(user));
  const active = await activeEntry(user);
  const lines = week.byTask
    .slice(0, 6)
    .map((t) => `• ${t.label}: ${fmtDur(t.minutes)}${t.est ? ` (tahmin ${fmtDur(t.est)})` : ""}`);
  return [
    active ? `⏱️ Şu an: ${active.label} (${fmtDur((Date.now() - Date.parse(active.started_at)) / 60000)})` : "⏱️ Kronometre kapalı",
    await goalLine(user),
    lines.length ? `\nBu hafta en çok:\n${lines.join("\n")}` : "",
    `\n${motto(user)}`,
  ]
    .filter(Boolean)
    .join("\n");
}
