import crypto from "node:crypto";
import { env } from "./env";
import type { User } from "./types";

const SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.readonly",
].join(" ");

const redirectUri = () => `${env.appUrl}/api/google/callback`;

// ---- OAuth bağlantısını imzalı link ile kullanıcıya bağlama ----
export function sign(value: string): string {
  return crypto.createHmac("sha256", env.appSecret).update(value).digest("base64url").slice(0, 32);
}
export function verify(value: string, sig: string): boolean {
  const expected = sign(value);
  return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

export function connectLink(userId: string): string {
  return `${env.appUrl}/api/google/auth?u=${userId}&sig=${sign(userId)}`;
}

export function authUrl(userId: string): string {
  const p = new URLSearchParams({
    client_id: env.googleClientId,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: SCOPES,
    access_type: "offline",
    prompt: "consent",
    state: `${userId}.${sign(userId)}`,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

async function tokenRequest(params: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.googleClientId,
      client_secret: env.googleClientSecret,
      ...params,
    }),
  });
  const data = (await res.json()) as { access_token?: string; refresh_token?: string; error?: string };
  if (!res.ok || !data.access_token) throw new Error(`Google token: ${data.error ?? res.status}`);
  return data;
}

export function exchangeCode(code: string) {
  return tokenRequest({ code, grant_type: "authorization_code", redirect_uri: redirectUri() });
}

async function accessToken(user: User): Promise<string> {
  if (!user.google_refresh_token) throw new Error("Google bağlı değil");
  const t = await tokenRequest({ refresh_token: user.google_refresh_token, grant_type: "refresh_token" });
  return t.access_token!;
}

async function gcal<T>(user: User, path: string, init: RequestInit = {}, token?: string): Promise<T> {
  const tok = token ?? (await accessToken(user));
  const res = await fetch(`https://www.googleapis.com/calendar/v3${path}`, {
    ...init,
    headers: { authorization: `Bearer ${tok}`, "content-type": "application/json", ...(init.headers || {}) },
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json();
  if (!res.ok) throw new Error(`Google Calendar ${path}: ${JSON.stringify(data).slice(0, 300)}`);
  return data as T;
}

const cal = (user: User) => encodeURIComponent(user.calendar_id || "primary");

/** Takvimdeki dolu aralıklar (ms) */
export async function busyIntervals(user: User, fromISO: string, toISO: string) {
  type FB = { calendars: Record<string, { busy: { start: string; end: string }[] }> };
  const id = user.calendar_id || "primary";
  const data = await gcal<FB>(user, "/freeBusy", {
    method: "POST",
    body: JSON.stringify({ timeMin: fromISO, timeMax: toISO, items: [{ id }] }),
  });
  const busy = data.calendars[id]?.busy ?? [];
  return busy.map((b) => ({ s: Date.parse(b.start), e: Date.parse(b.end) }));
}

export async function insertEvent(
  user: User,
  ev: { title: string; description: string; startISO: string; endISO: string },
): Promise<string> {
  const data = await gcal<{ id: string }>(user, `/calendars/${cal(user)}/events`, {
    method: "POST",
    body: JSON.stringify({
      summary: ev.title,
      description: ev.description,
      start: { dateTime: ev.startISO },
      end: { dateTime: ev.endISO },
      colorId: "9",
      // Bildirimleri bot yönetir; Google'ın kendi hatırlatmaları çift titreşim yapmasın
      reminders: { useDefault: false, overrides: [] },
      extendedProperties: { private: { odak: "1" } },
    }),
  });
  return data.id;
}

export async function patchEvent(user: User, eventId: string, patch: { endISO?: string; startISO?: string; title?: string }) {
  const body: Record<string, unknown> = {};
  if (patch.startISO) body.start = { dateTime: patch.startISO };
  if (patch.endISO) body.end = { dateTime: patch.endISO };
  if (patch.title) body.summary = patch.title;
  await gcal(user, `/calendars/${cal(user)}/events/${encodeURIComponent(eventId)}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

export async function deleteEvent(user: User, eventId: string) {
  await gcal(user, `/calendars/${cal(user)}/events/${encodeURIComponent(eventId)}`, { method: "DELETE" }).catch(
    (e) => console.error(e),
  );
}
