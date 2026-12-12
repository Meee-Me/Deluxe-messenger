import { createClient } from "@supabase/supabase-js";
import { get } from "@vercel/blob";
import { generateClientTokenFromReadWriteToken } from "@vercel/blob/client";

// Encrypted attachments live in a PRIVATE Vercel Blob store. The files are already end-to-end encrypted in the browser;
// this route only lets conversation members upload and download them (membership is checked with the caller's own Supabase login).
export const runtime = "nodejs";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const PATH = new RegExp(`^(${UUID})/${UUID}$`, "i");
const MAX = 20 * 1024 * 1024 + 1024; // 20 MB file + encryption overhead
const reply = (body: unknown, status = 200) => Response.json(body, { status });

async function isMember(req: Request, conversation: string) {
  const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return false;
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { global: { headers: { Authorization: `Bearer ${jwt}` } } });
  // Row-level security only shows a conversation to its members.
  const { data } = await db.from("conversations").select("id").eq("id", conversation).maybeSingle();
  return !!data;
}

export async function POST(req: Request) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return reply({ error: "not_configured" }, 503);
  const body = await req.json().catch(() => ({}));
  const conversation = String(body.conversation || "");
  const size = Number(body.size) || 0;
  if (!new RegExp(`^${UUID}$`, "i").test(conversation) || size <= 0 || size > MAX) return reply({ error: "bad_request" }, 400);
  if (!(await isMember(req, conversation))) return reply({ error: "forbidden" }, 403);
  const pathname = `${conversation}/${crypto.randomUUID()}`;
  const token = await generateClientTokenFromReadWriteToken({
    token: process.env.BLOB_READ_WRITE_TOKEN, pathname, maximumSizeInBytes: size,
    allowOverwrite: false, addRandomSuffix: false, validUntil: Date.now() + 10 * 60 * 1000,
  });
  return reply({ pathname, token });
}

export async function GET(req: Request) {
  const path = new URL(req.url).searchParams.get("path") || "";
  const m = PATH.exec(path);
  if (!m) return reply({ error: "bad_request" }, 400);
  if (!(await isMember(req, m[1]))) return reply({ error: "forbidden" }, 403);
  const got = await get(path, { access: "private", useCache: false });
  if (!got || !got.stream) return reply({ error: "not_found" }, 404);
  return new Response(got.stream, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "private, no-store" } });
}
