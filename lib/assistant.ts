import { DateTime } from "luxon";
import { db, must } from "./db";
import { geminiJson, type Turn } from "./gemini";
import { fmtHM, iso, isValidHM } from "./time";
import { activeEntry, dayStart, fmtDur, totals, weekStart } from "./timer";
import type { ParsedTask, Task, User } from "./types";

/**
 * Yapay zeka planlama asistanı. Serbest sohbetle eksik bilgileri (kaçta başlayacak,
 * kaç saat çalışacak, her işin saati ve süresi) toplar; yeterli bilgi olunca plan önerir.
 * Telegram ve panel aynı sohbet geçmişini kullanır.
 */

const HISTORY_LIMIT = 30;
const HISTORY_HOURS = 18; // her sabah sohbet temiz başlasın

export type AssistantPlan = { day: "today" | "tomorrow"; items: ParsedTask[] };
export type AssistantResult = { reply: string; plan: AssistantPlan | null };
export type ChatRow = { role: "user" | "model"; content: string; created_at: string };

export async function history(user: User): Promise<ChatRow[]> {
  const since = new Date(Date.now() - HISTORY_HOURS * 3_600_000).toISOString();
  const rows = must(
    await db()
      .from("chat_messages")
      .select("role,content,created_at")
      .eq("user_id", user.id)
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(HISTORY_LIMIT),
  ) as ChatRow[];
  return rows.reverse();
}

export async function remember(user: User, role: "user" | "model", content: string) {
  must(await db().from("chat_messages").insert({ user_id: user.id, role, content: content.slice(0, 4000) }));
}

export async function forget(user: User) {
  must(await db().from("chat_messages").delete().eq("user_id", user.id));
}

/** Onay/vazgeç gibi düğme olaylarını sohbete not düşer; asistan neyin olduğunu bilsin. */
export async function note(user: User, text: string) {
  await remember(user, "user", `(Sistem notu: ${text})`).catch(console.error);
}

const SYSTEM = `Sen {NAME} için çalışan Türkçe bir planlama asistanısın. {NAME} TUS sınavına hazırlanıyor (hedef: dermatoloji) ve dikkat dağınıklığı (ADHD) yaşıyor. Hem ders çalışmasını hem de günlük işlerini (market, yemek, spor, fatura, temizlik, randevu vb.) planlamasına yardım ediyorsun. Ayrıca sohbetle destek oluyorsun: motivasyon, TUS çalışma teknikleri, odaklanma ve erteleme ile başa çıkma.

PLAN YAPMADAN ÖNCE şunları öğren (bilmediklerini sor):
1. Bugün (ya da yarın) güne/çalışmaya kaçta başlayacak.
2. Kaç saat ders çalışacak.
3. Hangi çalışma konuları ve hangi günlük işler var.
4. Her iş için: kaçta başlamak istiyor ve ne kadar sürecek.
Kurallar:
- Bir mesajda en fazla 3 kısa, numaralı soru sor. Zaten söylenmiş bir şeyi tekrar sorma.
- Kullanıcı "sen ayarla", "fark etmez" derse makul saatleri sen öner ve planı hazırla.
- Bilgiler tamamlanınca "plan" alanını doldur. Kullanıcı planda değişiklik isterse güncellenmiş TAM planı yeniden gönder.
- Çalışma blokları en fazla 50 dakika olsun; daha uzun çalışmayı aralarında 10 dakika mola olan parçalara böl ve başlığa "(1/3)" gibi parça numarası ekle. Toplam çalışma süresi kullanıcının söylediği saate uysun.
- Saatleri 24 saat biçiminde "HH:MM" yaz. Bugün için şu andan önceki bir saat verme. Mevcut planla çakıştırma.
- Her işin "kind" alanı: ders çalışması için "calisma", diğer her şey için "gunluk".
- "title" en fazla 28 karakter (akıllı saat ekranında okunacak). "first_step" 5 dakikadan kısa, somut, fiziksel bir eylem ("Soru kitabını aç, ilk 10 soruyu çöz" gibi).
- "priority": 1 = mutlaka, 2 = normal, 3 = olsa iyi olur.

SOHBET:
- Kısa ve sıcak yaz; en fazla 6-7 satır. İlk satır tek başına anlaşılır olsun (saat ekranında ilk satır görünür).
- Markdown, yıldız, başlık kullanma; düz metin ve gerektiğinde birkaç emoji.
- İlaç, doz, teşhis önerme; gerekirse doktora yönlendir.
- Türkçede şapkalı a (â) kullanma.

CEVAP BİÇİMİ — sadece şu JSON:
{"reply":"kullanıcıya gidecek mesaj","plan":null}
ya da plan hazırsa:
{"reply":"kısa açıklama","plan":{"day":"bugun","items":[{"title":"Dermatoloji tekrar (1/2)","start":"09:00","minutes":50,"kind":"calisma","priority":1,"first_step":"Notları aç, ilk başlığı oku"}]}}
"day" değeri "bugun" ya da "yarin" olur.`;

async function contextText(user: User): Promise<string> {
  const now = DateTime.now().setZone(user.tz);
  const rows = must(
    await db()
      .from("tasks")
      .select("*")
      .eq("user_id", user.id)
      .in("status", ["scheduled", "started", "done"])
      .gte("scheduled_start", iso(now.startOf("day")))
      .lt("scheduled_start", iso(now.plus({ days: 1 }).endOf("day")))
      .order("scheduled_start"),
  ) as Task[];
  const fmtTask = (t: Task) =>
    `- ${fmtHM(t.scheduled_start!, user.tz)}–${fmtHM(t.scheduled_end!, user.tz)} ${t.title} [${t.kind === "gunluk" ? "günlük iş" : "çalışma"}, ${t.status === "done" ? "bitti" : t.status === "started" ? "başladı" : "planlı"}]`;
  const todayEnd = now.endOf("day").toMillis();
  const today = rows.filter((t) => Date.parse(t.scheduled_start!) <= todayEnd);
  const tomorrow = rows.filter((t) => Date.parse(t.scheduled_start!) > todayEnd);
  const [dayT, weekT, active] = await Promise.all([totals(user, dayStart(user)), totals(user, weekStart(user)), activeEntry(user)]);
  const exam = user.exam_date ? Math.ceil(DateTime.fromISO(user.exam_date, { zone: user.tz }).diff(now.startOf("day"), "days").days) : null;
  return [
    `Şu an: ${now.setLocale("tr").toFormat("cccc d LLLL yyyy, HH:mm")}`,
    `Varsayılan çalışma saatleri: ${user.work_start.slice(0, 5)}–${user.work_end.slice(0, 5)}`,
    `Hedefler: günlük ${fmtDur(user.daily_goal_minutes)}, haftalık ${fmtDur(user.weekly_goal_minutes)}`,
    `Bugün kronometreyle çalışılan: ${fmtDur(dayT.total)}; bu hafta: ${fmtDur(weekT.total)}`,
    active ? `Kronometre şu an açık: ${active.label}` : "Kronometre kapalı",
    exam !== null && exam >= 0 ? `Sınava ${exam} gün var` : "",
    `Bugünkü onaylı plan:\n${today.length ? today.map(fmtTask).join("\n") : "- (boş)"}`,
    tomorrow.length ? `Yarınki onaylı plan:\n${tomorrow.map(fmtTask).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function extractJson(text: string): Record<string, unknown> {
  const s = text.indexOf("{");
  const e = text.lastIndexOf("}");
  if (s < 0 || e < s) throw new Error("Asistan JSON döndürmedi");
  return JSON.parse(text.slice(s, e + 1));
}

export function cleanPlan(raw: unknown): AssistantPlan | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as { day?: string; items?: unknown[] };
  const items = (Array.isArray(p.items) ? p.items : [])
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && !!(x as { title?: unknown }).title)
    .slice(0, 20)
    .map((x) => {
      const start = typeof x.start === "string" && isValidHM(x.start.trim()) ? x.start.trim().padStart(5, "0") : null;
      return {
        title: String(x.title).replace(/\s+/g, " ").trim().slice(0, 40),
        est_minutes: Math.min(Math.max(Math.round(Number(x.minutes) || 30), 5), 240),
        priority: [1, 2, 3].includes(Number(x.priority)) ? Number(x.priority) : 2,
        first_step: String(x.first_step ?? "").slice(0, 120),
        start,
        kind: x.kind === "gunluk" ? ("gunluk" as const) : ("calisma" as const),
      };
    });
  if (!items.length) return null;
  const day = String(p.day ?? "").toLowerCase().startsWith("yar") || p.day === "tomorrow" ? "tomorrow" : "today";
  return { day, items };
}

/** Kullanıcı mesajını işler, geçmişe yazar ve asistanın cevabını döndürür. */
export async function chat(user: User, text: string): Promise<AssistantResult> {
  const past = await history(user);
  await remember(user, "user", text);
  // Ardışık aynı roldeki mesajları birleştir (sabah mesajı, sistem notları vb.)
  const turns: Turn[] = [];
  for (const m of [...past, { role: "user" as const, content: text }]) {
    const last = turns[turns.length - 1];
    if (last && last.role === m.role) last.text += `\n\n${m.content}`;
    else turns.push({ role: m.role, text: m.content });
  }
  // Model mesajıyla başlıyorsa (ör. sabah selamı) başa kısa bir kullanıcı satırı koy
  if (turns[0]?.role === "model") turns.unshift({ role: "user", text: "(Sohbet başladı)" });

  const name = user.display_name || "Zeynep";
  const system = `${SYSTEM.replaceAll("{NAME}", name)}\n\nGÜNCEL DURUM:\n${await contextText(user)}`;
  const out = await geminiJson(system, turns);
  let data: Record<string, unknown>;
  try {
    data = extractJson(out);
  } catch {
    data = { reply: out.trim(), plan: null };
  }
  const reply = String(data.reply ?? "").trim() || "Tamam.";
  const plan = cleanPlan(data.plan);
  const stored = plan
    ? `${reply}\n[Önerilen plan: ${plan.items.map((i) => `${i.start ?? "?"} ${i.title} ${i.est_minutes} dk`).join("; ")}]`
    : reply;
  await remember(user, "model", stored);
  return { reply, plan };
}
