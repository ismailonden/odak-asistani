import type { ParsedTask } from "./types";

/**
 * Yapay zekasız, ücretsiz görev ayrıştırıcı.
 * "rapor yaz 2 saat, bankayı ara!, makale oku 45 dk, belki market"
 *  → süre, öncelik, ilk adım ve 45 dk'lık parçalar.
 */

const lower = (s: string) => s.toLocaleLowerCase("tr");

// JS'deki \b Türkçe harfleri (ç, ö, ş...) tanımaz; Unicode duyarlı sınır kullanıyoruz.
const L = "(?<![\\p{L}\\d])";
const R = "(?![\\p{L}\\d])";
const word = (alts: string, endBoundary = false) => new RegExp(`${L}(?:${alts})${endBoundary ? R : ""}`, "iu");

type Category = { re: RegExp; minutes: number; first: string; steps: string[]; gunluk?: boolean };

// Sıra önemli: ilk eşleşen kategori kullanılır
const CATEGORIES: Category[] = [
  // TUS çalışma türleri (önce bunlar denenir)
  {
    re: word("soru|deneme|test|vaka"),
    minutes: 60,
    first: "Soru kitabını aç, ilk 10 soruyu çöz",
    steps: ["Soru kitabını aç", "İlk 10 soruyu süre tutarak çöz", "Yanlışları işaretle", "Yanlışların açıklamasını oku"],
  },
  {
    re: word("tekrar|özet|not|flash|kart"),
    minutes: 45,
    first: "Notları aç, ilk başlığı yüksek sesle tekrar et",
    steps: ["Notları aç", "İlk başlığı yüksek sesle tekrar et", "Bilmediğin 3 noktayı kartlara yaz", "Sonraki başlığa geç"],
  },
  {
    re: word("dahiliye|pediatri|cerrahi|kadın doğum|küçük staj|anatomi|fizyoloji|biyokimya|mikrobiyoloji|patoloji|farmakoloji|histoloji|dermatoloji|kardiyo|nefro|endokrin|nöroloji|psikiyatri"),
    minutes: 50,
    first: "Kitabı ilgili ünitede aç, ilk sayfayı oku",
    steps: ["Kitabı ilgili ünitede aç", "Sadece ilk alt başlığı oku", "3 anahtar bilgiyi not et", "5 soru çözerek pekiştir"],
  },
  {
    re: word("ara|arama|telefon|randevu"),
    gunluk: true,
    minutes: 10,
    first: "Telefonu al, numarayı bul",
    steps: ["Numarayı bul", "Söyleyeceğin 2 cümleyi not et", "Ara", "Sonucu tek satır not et"],
  },
  {
    re: word("mail|e-posta|eposta|mesaj|yanıtla|cevapla"),
    gunluk: true,
    minutes: 15,
    first: "E-postayı aç, konu satırını yaz",
    steps: ["E-postayı aç", "Konu satırını yaz", "3 madde halinde ana fikri yaz", "Gönder"],
  },
  {
    re: word("oku|incele|gözden geçir|değerlendir|kontrol"),
    minutes: 30,
    first: "Metni aç, ilk sayfayı oku",
    steps: ["Metni aç", "Sadece ilk sayfayı oku", "Bir cümlelik not al", "Sonraki bölümü seç"],
  },
  {
    re: word("rapor|makale|sunum|yaz|hazırla|taslak|tez|ödev|proje"),
    minutes: 50,
    first: "Dosyayı aç, ilk başlığı yaz",
    steps: ["Dosyayı aç", "Sadece başlıkları yaz", "İlk başlığa 3 cümle yaz", "Kalanı madde madde not et"],
  },
  {
    re: word("toplantı|görüşme|ders"),
    minutes: 60,
    first: "Bağlantıyı ve notlarını aç",
    steps: ["Bağlantıyı aç", "Notlarını önüne koy", "Sorularını 3 madde yaz"],
  },
  {
    re: word("market|alışveriş|satın|al" + R),
    gunluk: true,
    minutes: 30,
    first: "Alınacakları telefona yaz",
    steps: ["Listeyi telefona yaz", "Çantayı ve anahtarı al", "Çık"],
  },
  {
    re: word("temizle|topla|düzenle|yıka|çamaşır|bulaşık"),
    gunluk: true,
    minutes: 20,
    first: "Bir torba al, 5 eşya topla",
    steps: ["5 dk zamanlayıcı kur", "Sadece bir yüzeyi topla", "Çöpleri at", "Bir sonraki alanı seç"],
  },
  {
    re: word("spor|yürüyüş|koşu|egzersiz"),
    gunluk: true,
    minutes: 30,
    first: "Spor kıyafetini giy",
    steps: ["Kıyafeti giy", "Ayakkabıyı giy", "Kapıdan çık"],
  },
];

const DEFAULT: Category = {
  re: /$^/,
  minutes: 25,
  first: "Gerekenleri önüne koy, 2 dk başla",
  steps: ["Gerekenleri önüne koy", "5 dakikalık zamanlayıcı kur", "Sadece ilk küçük parçayı yap", "Bitince sıradakini seç"],
};

function categoryOf(title: string): Category {
  const t = lower(title);
  return CATEGORIES.find((c) => c.re.test(t)) ?? DEFAULT;
}

const HIGH = word("acil|önemli|mutlaka|kesin|bugün", true);
const LOW = word("belki|olursa|vakit kalırsa|fırsat bulursam|boşta", true);

function extractMinutes(s: string): { minutes: number | null; rest: string } {
  let rest = s;
  let minutes = 0;
  let found = false;
  const take = (re: RegExp, fn: (m: RegExpMatchArray) => number) => {
    const m = rest.match(re);
    if (m) {
      minutes += fn(m);
      found = true;
      rest = rest.replace(re, " ");
    }
  };
  take(/\b(\d+(?:[.,]\d+)?)\s*(saat|sa|h)\b/i, (m) => parseFloat(m[1].replace(",", ".")) * 60);
  take(/\b(\d+)\s*(dakika|dk|dak|min|m)\b/i, (m) => parseInt(m[1], 10));
  take(word("yarım saat", true), () => 30);
  take(word("çeyrek saat", true), () => 15);
  take(word("bir saat", true), () => 60);
  return { minutes: found ? Math.round(minutes) : null, rest };
}

function cleanTitle(s: string): string {
  let t = s
    .replace(/[!]+/g, " ")
    .replace(new RegExp(`${L}(?:acil|önemli|mutlaka|belki|vakit kalırsa|olursa)${R}\\s*:?`, "giu"), " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[-–•*\d.)\s]+/, "")
    .replace(/[.,;:\s]+$/, "");
  if (!t) return "";
  t = t.charAt(0).toLocaleUpperCase("tr") + t.slice(1);
  return t.length > 28 ? t.slice(0, 27).trimEnd() + "…" : t;
}

const NOTES = [
  "Hepsini aynı anda düşünmene gerek yok, sırası gelince haber vereceğim.",
  "Sadece ilk işe odaklan, gerisini ben tutuyorum.",
  "Planın hazır. Zamanı gelince saatine yazarım.",
];

export function parseTasksLocal(text: string): { tasks: ParsedTask[]; note: string } {
  const pieces = text
    .split(new RegExp(`\\n|(?<!\\d),|,(?!\\d)|;|•|\\s-\\s|${L}sonra${R}`, "giu"))
    .map((s) => s.trim())
    .filter((s) => s.length > 1);

  const tasks: ParsedTask[] = [];
  for (const piece of pieces) {
    const l = lower(piece);
    const priority = piece.includes("!") || HIGH.test(l) ? 1 : LOW.test(l) ? 3 : 2;
    const { minutes, rest } = extractMinutes(piece);
    const title = cleanTitle(rest);
    if (!title) continue;
    const cat = categoryOf(title);
    const total = Math.min(Math.max(minutes ?? cat.minutes, 5), 8 * 60);

    // 50 dk'dan uzun işler 45 dk'lık parçalara bölünür
    const parts = total > 50 ? Math.ceil(total / 45) : 1;
    const each = Math.round(total / parts / 5) * 5 || 5;
    for (let i = 0; i < parts; i++) {
      const suffix = parts > 1 ? ` (${i + 1}/${parts})` : "";
      const base = suffix && title.length + suffix.length > 28 ? title.slice(0, 28 - suffix.length - 1) + "…" : title;
      tasks.push({
        title: base + suffix,
        est_minutes: each,
        priority,
        first_step: i === 0 ? cat.first : "Kaldığın yeri aç, son satırı oku",
        kind: cat.gunluk ? "gunluk" : "calisma",
      });
    }
    if (tasks.length >= 15) break;
  }
  return { tasks: tasks.slice(0, 15), note: NOTES[Math.floor(Math.random() * NOTES.length)] };
}

export function splitTaskLocal(title: string): string[] {
  return categoryOf(title.replace(/\s*\(\d+\/\d+\)$/, "")).steps;
}
