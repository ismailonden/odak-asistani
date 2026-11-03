import { authUrl, verify } from "@/lib/google";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const u = url.searchParams.get("u") ?? "";
  const sig = url.searchParams.get("sig") ?? "";
  if (!u || !verify(u, sig)) return new Response("Geçersiz bağlantı", { status: 400 });
  return Response.redirect(authUrl(u), 302);
}
