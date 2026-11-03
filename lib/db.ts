import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
import type { User } from "./types";

let client: SupabaseClient | null = null;

export function db(): SupabaseClient {
  if (!client) {
    client = createClient(env.supabaseUrl, env.supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return client;
}

export function must<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(`DB: ${res.error.message}`);
  return res.data as T;
}

export async function getUserByChat(chatId: number): Promise<User | null> {
  const res = await db().from("users").select("*").eq("telegram_chat_id", chatId).maybeSingle();
  return must(res) as User | null;
}

export async function getUserById(id: string): Promise<User> {
  return must(await db().from("users").select("*").eq("id", id).single()) as User;
}

export async function getOrCreateUser(chatId: number): Promise<{ user: User; created: boolean }> {
  const existing = await getUserByChat(chatId);
  if (existing) return { user: existing, created: false };
  const user = must(
    await db().from("users").insert({ telegram_chat_id: chatId }).select("*").single(),
  ) as User;
  return { user, created: true };
}
