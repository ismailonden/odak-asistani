import { DateTime } from "luxon";

export function hm(s: string): { hour: number; minute: number } {
  const [h, m] = s.split(":").map(Number);
  return { hour: h, minute: m };
}

export function isValidHM(s: string): boolean {
  return /^([01]?\d|2[0-3]):[0-5]\d$/.test(s);
}

/** Verilen günün (kullanıcı saat diliminde) HH:MM anı */
export function localAt(tz: string, day: DateTime, time: string): DateTime {
  const { hour, minute } = hm(time);
  return day.setZone(tz).set({ hour, minute, second: 0, millisecond: 0 });
}

/** Bugünün veya (geçtiyse) yarının HH:MM anı */
export function nextLocal(tz: string, time: string): DateTime {
  const now = DateTime.now().setZone(tz);
  let t = localAt(tz, now, time);
  if (t <= now.plus({ seconds: 30 })) t = t.plus({ days: 1 });
  return t;
}

export function fmtHM(iso: string, tz: string): string {
  return DateTime.fromISO(iso).setZone(tz).toFormat("HH:mm");
}

export function iso(dt: DateTime): string {
  return dt.toUTC().toISO()!;
}

const FIVE_MIN = 5 * 60_000;
export function ceil5(ms: number): number {
  return Math.ceil(ms / FIVE_MIN) * FIVE_MIN;
}
