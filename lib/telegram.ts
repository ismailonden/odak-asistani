import { botToken } from "./config";

export type Button = { text: string; callback_data: string } | { text: string; url: string };
export type Keyboard = Button[][];

async function call<T = unknown>(method: string, body: Record<string, unknown>): Promise<T> {
  const token = await botToken();
  if (!token) throw new Error("Bot token'ı yok");
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as { ok: boolean; result: T; description?: string };
  if (!data.ok) throw new Error(`Telegram ${method}: ${data.description}`);
  return data.result;
}

/** chatId yoksa (sadece web'den kullanılan hesap) sessizce geçer. */
export async function sendMessage(chatId: number | null, text: string, keyboard?: Keyboard) {
  if (!chatId) return null;
  return call("sendMessage", {
    chat_id: chatId,
    text,
    link_preview_options: { is_disabled: true },
    ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
  });
}

export function sendTyping(chatId: number) {
  return call("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => undefined);
}

export function answerCallback(id: string, text?: string) {
  return call("answerCallbackQuery", { callback_query_id: id, ...(text ? { text } : {}) }).catch(() => undefined);
}

/** Basılan mesajın butonlarını kaldırır (aynı butona iki kez basılmasın) */
export function clearButtons(chatId: number, messageId: number) {
  return call("editMessageReplyMarkup", {
    chat_id: chatId,
    message_id: messageId,
    reply_markup: { inline_keyboard: [] },
  }).catch(() => undefined);
}

// Saatte okunacak bildirimlerin butonları
export const kb = {
  start: (id: string): Keyboard => [
    [
      { text: "▶️ Başladım", callback_data: `started:${id}` },
      { text: "⏰ 10 dk", callback_data: `snooze:${id}` },
    ],
    [{ text: "🧩 Parçala", callback_data: `split:${id}` }],
  ],
  checkin: (id: string): Keyboard => [[{ text: "✅ Bitti", callback_data: `done:${id}` }]],
  // Kronometre çalışırken
  running: (taskId?: string | null): Keyboard =>
    taskId
      ? [[{ text: "✅ İş bitti", callback_data: `done:${taskId}` }, { text: "⏹️ Durdur", callback_data: "tstop:0" }]]
      : [[{ text: "⏹️ Durdur", callback_data: "tstop:0" }]],
  end: (id: string): Keyboard => [
    [
      { text: "✅ Bitti", callback_data: `done:${id}` },
      { text: "➕ 15 dk", callback_data: `extend:${id}` },
    ],
    [{ text: "📥 Sonra", callback_data: `later:${id}` }],
  ],
  proposal: (batch: string): Keyboard => [
    [{ text: "✅ Takvime ekle", callback_data: `commit:${batch}` }],
    [
      { text: "📅 Yarına kur", callback_data: `tomorrow:${batch}` },
      { text: "❌ Vazgeç", callback_data: `cancel:${batch}` },
    ],
  ],
};
