import Anthropic from "@anthropic-ai/sdk";
import { env } from "./env";
import { geminiJson, geminiKey } from "./gemini";
import { parseTasksLocal, splitTaskLocal } from "./parse";
import type { ParsedTask } from "./types";

let client: Anthropic | null = null;
const ai = () => (client ??= new Anthropic({ apiKey: env.anthropicKey }));

const PLAN_SYSTEM = `Sen ADHD'li yetişkinler için çalışan bir planlama asistanısın.
Kullanıcı aklındaki işleri dağınık bir mesajla yazar. Görevin:
- Mesajdan yapılacak işleri çıkar. Belirsizse makul bir yorum yap, soru sorma.
- 50 dakikadan uzun işleri en fazla 45 dakikalık parçalara böl ("Rapor yaz (1/3)" gibi).
- Süre tahminlerini gerçekçi yap; ADHD'de işler tahmin edilenden uzun sürer.
- Başlıklar en fazla 28 karakter olsun, çünkü akıllı saat ekranında okunacak.
- first_step: işe başlamak için 5 dakikadan kısa, somut, fiziksel bir eylem
  ("Laptopu aç, rapor dosyasını aç" gibi). "Odaklan" gibi soyut ifadeler yazma.
- priority: 1 = bugün mutlaka / son tarihli, 2 = normal, 3 = olsa iyi olur.
- note: kullanıcıya tek cümlelik, sıcak ama abartısız bir yorum.
Türkçede şapkalı a (â) kullanma.
SADECE şu JSON'u döndür, başka hiçbir şey yazma:
{"tasks":[{"title":"...","est_minutes":25,"priority":2,"first_step":"...","kind":"calisma"}],"note":"..."}
kind: ders çalışması için "calisma", diğer günlük işler için "gunluk".`;

const SPLIT_SYSTEM = `Sen ADHD'li yetişkinlere yardım eden bir koçsun. Verilen işi başlamayı
kolaylaştıran 3-5 mikro adıma böl. İlk adım 2 dakikadan kısa ve çok somut olsun.
Her adım en fazla 40 karakter. Türkçede şapkalı a (â) kullanma.
SADECE şu JSON'u döndür: {"steps":["...","..."]}`;

function extractJson<T>(text: string): T {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("Model JSON döndürmedi");
  return JSON.parse(text.slice(start, end + 1)) as T;
}

/** Yapay zeka var mı? Önce ücretsiz Gemini, yoksa (ücretli) Claude. */
async function hasAI(): Promise<boolean> {
  return Boolean((await geminiKey()) || env.anthropicKey);
}

async function ask(system: string, user: string, maxTokens: number): Promise<string> {
  if (await geminiKey()) return geminiJson(system, [{ role: "user", text: user }], { temperature: 0.4 });
  const msg = await ai().messages.create({
    model: env.anthropicModel,
    max_tokens: maxTokens,
    system,
    messages: [{ role: "user", content: user }],
  });
  return msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
}

export async function parseTasks(text: string, nowLocal: string): Promise<{ tasks: ParsedTask[]; note: string }> {
  if (!(await hasAI())) return parseTasksLocal(text);
  try {
    return await parseTasksAI(text, nowLocal);
  } catch (e) {
    console.error("AI ayrıştırma başarısız, yerel ayrıştırıcıya geçiliyor", e);
    return parseTasksLocal(text);
  }
}

async function parseTasksAI(text: string, nowLocal: string): Promise<{ tasks: ParsedTask[]; note: string }> {
  const out = await ask(PLAN_SYSTEM, `Şu an: ${nowLocal}\nKullanıcının mesajı:\n${text}`, 2000);
  const data = extractJson<{ tasks?: Partial<ParsedTask>[]; note?: string }>(out);
  const tasks = (data.tasks ?? [])
    .filter((t) => t.title)
    .slice(0, 15)
    .map((t) => ({
      title: String(t.title).slice(0, 60),
      est_minutes: Math.min(Math.max(Number(t.est_minutes) || 25, 5), 120),
      priority: [1, 2, 3].includes(Number(t.priority)) ? Number(t.priority) : 2,
      first_step: String(t.first_step ?? "").slice(0, 120),
      kind: (t as { kind?: string }).kind === "gunluk" ? ("gunluk" as const) : ("calisma" as const),
    }));
  return { tasks, note: data.note ?? "" };
}

export async function splitTask(title: string, firstStep: string | null): Promise<string[]> {
  if (!(await hasAI())) return splitTaskLocal(title);
  try {
    const steps = await splitTaskAI(title, firstStep);
    return steps.length ? steps : splitTaskLocal(title);
  } catch (e) {
    console.error(e);
    return splitTaskLocal(title);
  }
}

async function splitTaskAI(title: string, firstStep: string | null): Promise<string[]> {
  const out = await ask(SPLIT_SYSTEM, `İş: ${title}\nMevcut ilk adım: ${firstStep ?? "-"}`, 600);
  const data = extractJson<{ steps?: string[] }>(out);
  return (data.steps ?? []).map(String).slice(0, 5);
}
