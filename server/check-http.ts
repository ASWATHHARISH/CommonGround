// Run with node --import tsx server/check-http.ts.
// Spawn a separate loopback app backed by an ephemeral database.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import type { Data } from "../src/lib/model.ts";

const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const endpoint = probe.address();
assert.ok(endpoint && typeof endpoint !== "string");
const port = endpoint.port;
await new Promise<void>((resolve) => probe.close(() => resolve()));
const origin = "http://127.0.0.1:" + port;
const app = spawn(process.execPath, ["--import", "tsx", "server/start.ts"], {
  env: {
    ...process.env,
    PORT: String(port),
    CG_TEST: "1",
    CG_LIVE_REVIEW: "0",
  },
  stdio: ["ignore", "pipe", "inherit"],
});

async function request(path: string, cookie = "", data?: unknown) {
  const posted = data !== undefined;
  return fetch(origin + "/api/" + path, {
    headers: { origin, cookie, "content-type": "application/json" },
    method: posted ? "POST" : "GET",
    body: posted ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(8_000),
  });
}

const feeds: AbortController[] = [];
async function account(name: string) {
  const response = await request("signup", "", {
    display_name: name,
    email: name + "@example.test",
    password: randomUUID(),
    timezone: "Asia/Kolkata",
  });
  assert.equal(response.status, 200, "signup");
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const id = (await response.json()).user.id as string;
  async function action(
    action: string,
    data: Record<string, unknown>,
    allowed = true,
  ) {
    const result = await request("action", cookie, { action, data });
    if (allowed) assert.equal(result.status, 200, action);
    else
      assert.ok(
        result.status >= 400 && result.status < 500,
        "denied " + action,
      );
    return result.json();
  }
  async function read(): Promise<Data> {
    const result = await request("data", cookie);
    assert.equal(result.status, 200);
    return result.json();
  }
  const controller = new AbortController();
  feeds.push(controller);
  const stream = await fetch(origin + "/api/events", {
    headers: { origin, cookie },
    signal: controller.signal,
  });
  assert.equal(stream.status, 200);
  assert.ok(stream.body);
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  let received = "";
  const drain = async () => {
    while (!controller.signal.aborted) {
      const result = await reader.read();
      if (result.done) break;
      received += result.value;
    }
  };
  void drain().catch(() => {});
  function count() {
    const updates = received
      .split("\n")
      .filter((line) => line.startsWith("data:"));
    assert.ok(
      updates.every((line) => line === "data: refresh"),
      "Events must contain only a refresh signal",
    );
    return updates.length;
  }
  async function changed(previous: number) {
    for (let n = 0; n < 100 && count() === previous; n++) await wait(20);
    assert.ok(count() > previous, "Expected a live update for " + name);
  }
  const review = (space_id: string) => request("analyze", cookie, { space_id });
  return { action, read, count, changed, id, review };
}

try {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Server startup timed out")),
      20_000,
    );
    app.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("Local workspace failed to start"));
    });
    app.stdout.on("data", (chunk) => {
      if (chunk.toString().includes(origin)) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  const site = await fetch(origin);
  assert.equal(site.status, 200);
  const html = await site.text();
  assert.ok(!html.includes("@vite/client"));
  const entry = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  assert.ok(entry);
  assert.equal((await fetch(origin + entry, { method: "HEAD" })).status, 200);
  assert.equal((await request("data")).status, 401);
  const invalid = await fetch(origin + "/api/logout", {
    method: "POST",
    headers: { origin: "https://other.example" },
  });
  assert.equal(invalid.status, 403);
  assert.equal(
    (await fetch(origin + "/server/db.ts", { method: "HEAD" })).status,
    403,
  );
  const [alex, sam, mira] = await Promise.all(
    ["Alex", "Sam", "Mira"].map(account),
  );
  const { id: space_id } = await alex.action("create_space", {
    name: "Group project",
    description: "",
  });
  const { token } = await alex.action("invite", { space_id });
  assert.ok(typeof token === "string" && token.length >= 32);
  await sam.action("join", { token });
  await mira.action("join", { token }, false);
  assert.equal((await sam.read()).space_members.length, 2);
  await wait(80);
  const fromSam = {
    space_id,
    body: "I will write the outline.",
    client_message_id: randomUUID(),
  };
  const alexBefore = alex.count();
  await sam.action("send", fromSam);
  await alex.changed(alexBefore);
  await sam.action("send", fromSam);
  assert.equal((await alex.read()).messages.length, 1);
  const samBefore = sam.count();
  await alex.action("send", {
    space_id,
    body: "Thanks!",
    client_message_id: randomUUID(),
  });
  await sam.changed(samBefore);
  assert.equal((await sam.read()).messages.length, 2);
  await mira.action(
    "send",
    { ...fromSam, client_message_id: randomUUID() },
    false,
  );
  await alex.action("resource", {
    space_id,
    title: "Brief",
    url: "https://example.test/brief",
  });
  await alex.action("create_task", {
    space_id,
    title: "Review outline",
    assignee_id: alex.id,
  });
  const shared = await sam.read();
  assert.equal(shared.resources.length, 1);
  assert.equal(shared.tasks.length, 1);
  // Configuration and access failures cannot turn chat into an automatic task.
  assert.equal((await mira.review(space_id)).status, 403);
  // The test server never loads real provider credentials. Failed attempts
  // still count against Sam's review quota, not Alex's or ordinary writes.
  for (let attempt = 0; attempt < 3; attempt++)
    assert.equal((await sam.review(space_id)).status, 503);
  const limited = await sam.review(space_id);
  assert.equal(limited.status, 429);
  assert.match((await limited.json()).error, /minute/);
  assert.equal((await alex.review(space_id)).status, 503);
  assert.equal((await sam.read()).ai_suggestions.length, 0);
  const afterLimit = alex.count();
  await sam.action("send", {
    space_id,
    body: "The outline is ready for review.",
    client_message_id: randomUUID(),
  });
  await alex.changed(afterLimit);
  assert.equal((await alex.read()).messages.length, 3);
  const personal = await sam.action("create_task", {
    title: "Private follow-up",
  });
  assert.ok((await sam.read()).tasks.some((t) => t.id === personal.id));
  assert.ok(!(await alex.read()).tasks.some((t) => t.id === personal.id));
  await mira.action("delete_task", { id: personal.id, version: 1 }, false);
  assert.ok((await sam.read()).tasks.some((t) => t.id === personal.id));
  await sam.action("delete_task", { id: personal.id, version: 1 });
  const proposal = await sam.action("propose", {
    kind: "new_task",
    space_id,
    title: "Share slides",
    assignee_id: alex.id,
  });
  assert.equal(proposal.status, "pending");
  assert.equal((await alex.read()).tasks.length, 1);
  await mira.action("approve", { id: proposal.id }, false);
  await sam.action("approve", { id: proposal.id }, false);
  const approved = await alex.action("approve", { id: proposal.id });
  assert.equal(approved.status, "approved");
  await alex.action("approve", { id: proposal.id });
  const reflected = await sam.read();
  assert.equal(reflected.tasks.length, 2);
  assert.equal(
    reflected.task_history.filter((h) => h.suggestion_id === proposal.id)
      .length,
    1,
  );
  const outside = await mira.read();
  for (const key of [
    "messages",
    "space_members",
    "spaces",
    "resources",
    "tasks",
    "task_history",
    "ai_suggestions",
    "suggestion_approvals",
  ] as const)
    assert.equal(outside[key].length, 0, key);
  assert.equal(mira.count(), 0, "Outsider should receive no shared signals");
  const beforeRemoval = sam.count();
  await alex.action("remove_member", { space_id, user_id: sam.id });
  await sam.changed(beforeRemoval);
  assert.equal((await sam.read()).messages.length, 0);
  await sam.action(
    "send",
    { ...fromSam, client_message_id: randomUUID() },
    false,
  );
  console.log(
    "HTTP checks passed • independent sessions, private invite, replay denial, chat both ways, scoped SSE, retry, links, tasks, review denial, missing provider and rate-limit recovery, private isolation, approval, outsider and member removal",
  );
} finally {
  for (const stream of feeds) stream.abort();
  app.kill("SIGTERM");
}
