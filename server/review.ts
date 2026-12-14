import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { z } from "zod";
import { ApiError } from "./auth.ts";
import { actionAs, asUser } from "./db.ts";

const reviewInput = z.object({ space_id: z.string().uuid() }).strict();

// Called only for an explicit, authorized review. Tests never inspect real credentials.
async function configuration(): Promise<Record<string, string | undefined>> {
  if (
    process.env.VITEST ||
    (process.env.CG_TEST === "1" && process.env.CG_LIVE_REVIEW !== "1")
  )
    return {};
  let config: Record<string, string | undefined> = {};
  try {
    config = parseEnv(await readFile("server/.env.local", "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      throw new ApiError(503, "Check the server configuration and retry.");
  }
  return {
    LLM_BASE_URL: config.LLM_BASE_URL || process.env.LLM_BASE_URL,
    LLM_MODEL: config.LLM_MODEL || process.env.LLM_MODEL,
    LLM_API_KEY: config.LLM_API_KEY || process.env.LLM_API_KEY,
  };
}

export async function review(userId: string, input: unknown) {
  const parsed = reviewInput.safeParse(input);
  if (!parsed.success)
    throw new ApiError(400, "Select a valid space to review.");
  const { space_id } = parsed.data;
  const access = await asUser(
    userId,
    "select id from public.spaces where id=$1",
    [space_id],
  );
  if (!access.rows.length)
    throw new ApiError(403, "You do not have access to this space.");
  const rpc = (action: string, data: Record<string, unknown>) => {
    if (
      !["begin_review", "save_draft"].includes(action) ||
      data.space_id !== space_id
    )
      throw new ApiError(403, "Invalid review scope.");
    return actionAs(userId, action, data);
  };
  const { analyze, ReviewError } =
    await import("../supabase/functions/analyze-commitments/analyze.ts");
  try {
    return await analyze(space_id, rpc, await configuration());
  } catch (error) {
    if (error instanceof ReviewError)
      throw new ApiError(error.status, error.message);
    throw error;
  }
}
