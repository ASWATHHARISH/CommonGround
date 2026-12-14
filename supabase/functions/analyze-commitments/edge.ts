import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { analyze, ReviewError } from "./analyze.ts";

// Auth is explicitly supplied with each request. No browser cookie is accepted.
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};
const body = z.strictObject({ space_id: z.uuid() });
const reply = (status: number, data: unknown) =>
  Response.json(data, { status, headers });

export async function handleReview(
  request: Request,
  env: Record<string, string | undefined>,
) {
  if (request.method === "OPTIONS")
    return new Response(null, { status: 204, headers });
  if (request.method !== "POST")
    return reply(405, { error: "Send a review request." });
  const auth = request.headers.get("Authorization");
  if (!auth?.startsWith("Bearer "))
    return reply(401, { error: "Please sign in again." });
  const raw = await request.text();
  if (raw.length > 512) return reply(413, { error: "Request too large." });
  let data;
  try {
    data = body.parse(JSON.parse(raw));
  } catch {
    return reply(400, { error: "Choose a valid space." });
  }
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY)
    return reply(503, { error: "Configure Supabase before running reviews." });
  try {
    const client = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: auth } },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    const user = await client.auth.getUser(auth.slice(7));
    if (user.error || !user.data.user)
      return reply(401, { error: "Please sign in again." });
    const result = await analyze(
      data.space_id,
      async (action, data) => {
        const { data: row, error } = await client.rpc("cg_action", {
          action,
          data,
        });
        if (error) throw error;
        return row;
      },
      env,
    );
    return reply(200, result);
  } catch (error) {
    if (error instanceof ReviewError)
      return reply(error.status, { error: error.message });
    const db = error as { code?: string; message?: string };
    if (db?.code === "P0001" && db.message?.startsWith("Review limit reached"))
      return reply(429, {
        error: "Review limit reached. Try again in a minute.",
      });
    if (db?.code === "42501" || db?.code === "P0001")
      return reply(403, { error: "You cannot review this space." });
    return reply(500, { error: "Review failed. Refresh and try again." });
  }
}
