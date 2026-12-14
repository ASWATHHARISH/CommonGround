import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { asUser, pool, actionAs } from "./db.ts";
import { review } from "./review.ts";
import {
  ApiError,
  closeSession,
  getSession,
  openSession,
  signIn,
  signUp,
} from "./auth.ts";

const actionRequest = z
  .object({
    action: z.enum([
      "profile",
      "create_task",
      "update_task",
      "toggle_task",
      "delete_task",
      "create_space",
      "invite",
      "join",
      "remove_member",
      "send",
      "resource",
      "propose",
      "edit_draft",
      "submit",
      "dismiss",
      "approve",
      "reject",
    ]),
    data: z.record(z.string(), z.unknown()),
  })
  .strict();
const tables = [
  "profiles",
  "settings",
  "tasks",
  "subtasks",
  "task_history",
  "spaces",
  "space_members",
  "messages",
  "resources",
  "ai_suggestions",
  "suggestion_approvals",
] as const;
// Constant identifiers only. PostgreSQL serializes date-only fields without timezone conversion.
const snapshot =
  "select jsonb_build_object(" +
  tables
    .map(
      (table) =>
        `'${table}', (select coalesce(jsonb_agg(t), '[]'::jsonb) from public.${table} t)`,
    )
    .join(",") +
  ") as data";

async function readJson(req: IncomingMessage) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json")
    throw new ApiError(415, "Expected JSON.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new ApiError(413, "Request too large.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new ApiError(400, "Invalid request.");
  }
}

type Stream = { id: string; token: string };
const streams = new Map<ServerResponse, Stream>();
function stream(response: ServerResponse, id: string, token: string) {
  response.writeHead(200, {
    "Content-Type": "text/event-stream",
    Connection: "keep-alive",
  });
  response.write(": connected\n\n");
  streams.set(response, { id, token });
  const heartbeat = setInterval(async () => {
    const active = await getSession(token).catch(() => null);
    if (active?.id !== id) response.end();
    else response.write(": ping\n\n");
  }, 25_000);
  response.on("close", () => {
    clearInterval(heartbeat);
    streams.delete(response);
  });
}

export async function listenForRefresh() {
  // Database actions touch only the affected users' rows. Notifications carry no record data.
  await pool.exec(`
    create or replace function auth.notify_local() returns trigger language plpgsql as $$
    begin
      perform pg_notify('local_refresh',new.id::text);
      return new;
    end $$;
    create or replace trigger local_refresh after insert or update on public.sync_events
    for each row execute function auth.notify_local();
  `);
  await pool.listen("local_refresh", (id) => {
    for (const [res, session] of streams)
      if (session.id === id) res.write("data: refresh\n\n");
  });
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  port: number,
) {
  const name = "cg_session_" + port;
  const token =
    req.headers.cookie
      ?.split("; ")
      .find((item) => item.startsWith(name + "="))
      ?.slice(name.length + 1) ?? "";
  const setCookie = (value: string) =>
    res.setHeader(
      "Set-Cookie",
      `${name}=${value}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${value ? 604800 : 0}`,
    );
  async function revoke() {
    await closeSession(token);
    for (const [response, stream] of streams)
      if (stream.token === token) response.end();
  }
  const route = req.method + " " + path;
  if (route === "POST /api/login" || route === "POST /api/signup") {
    const input = await readJson(req);
    const user =
      path === "/api/login" ? await signIn(input) : await signUp(input);
    await revoke();
    setCookie(await openSession(user.id));
    return { user };
  }
  if (route === "POST /api/logout") {
    await readJson(req);
    await revoke();
    setCookie("");
    return {};
  }
  const user = await getSession(token);
  if (route === "GET /api/session") return { user };
  if (!user) throw new ApiError(401, "Please sign in again.");
  if (route === "GET /api/events") return stream(res, user.id, token);
  if (route === "GET /api/data")
    return (await asUser<{ data: unknown }>(user.id, snapshot)).rows[0].data;
  if (route === "POST /api/analyze")
    return review(user.id, await readJson(req));
  if (route === "POST /api/action") {
    const input = actionRequest.safeParse(await readJson(req));
    if (!input.success) throw new ApiError(400, "Invalid action.");
    const { action, data } = input.data;
    return actionAs(user.id, action, data);
  }
  throw new ApiError(404, "Unknown route.");
}

function publicError(error: unknown) {
  if (error instanceof ApiError) return error;
  const code = (error as { code?: string })?.code;
  if (code === "P0001" && error instanceof Error)
    return new ApiError(400, error.message);
  if (code === "42501")
    return new ApiError(403, "You do not have access to this item.");
  if (code === "23505")
    return new ApiError(409, "This already exists. Refresh and try again.");
  if (code?.startsWith("22") || code?.startsWith("23"))
    return new ApiError(400, "Check the supplied values and try again.");
  return new ApiError(500, "Could not complete the request. Try again.");
}

export async function api(
  req: IncomingMessage,
  res: ServerResponse,
  port: number,
) {
  res.setHeader("Cache-Control", "no-store");
  try {
    const output = await handle(req, res, req.url ?? "", port);
    if (res.headersSent) return;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(output ?? {}));
  } catch (error) {
    if (res.headersSent) return res.end();
    const safe = publicError(error);
    res.writeHead(safe.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: safe.message }));
  }
}

// Prevent DNS rebinding and cross-origin browser mutations, including local ports.
export function isLocalRequest(
  req: Pick<IncomingMessage, "headers" | "url" | "method">,
  port: number,
) {
  const address = "127.0.0.1:" + port;
  const origin = "http://" + address;
  // Keep server source, local credentials and database files out of the asset handler.
  try {
    const path = decodeURIComponent((req.url ?? "").split("?")[0]).replaceAll(
      "\\",
      "/",
    );
    if (
      /(?:^|\/)(?:server|\.local|\.git|\.env(?:\.[^/]*)?)(?:\/|$)/i.test(path)
    )
      return false;
  } catch {
    return false;
  }
  if (req.headers.host !== address) return false;
  if (req.headers.origin !== undefined && req.headers.origin !== origin)
    return false;
  if (req.method === "POST" && req.headers.origin !== origin) return false;
  if (
    req.url?.startsWith("/api/") &&
    req.headers["sec-fetch-site"] === "cross-site"
  )
    return false;
  return true;
}
