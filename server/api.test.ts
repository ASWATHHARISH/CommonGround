import { analyze } from "../supabase/functions/analyze-commitments/analyze.ts";
import type { Data } from "../src/lib/model.ts";
import { EventEmitter } from "node:events";
import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { api, listenForRefresh, isLocalRequest } from "./api.ts";
import { actionAs, startDB, stopDB, pool, asUser } from "./db.ts";

const port = 5173;
function originCheck(host: string, origin?: string) {
  return isLocalRequest(
    { headers: { host, origin }, url: "/api/signup", method: "POST" },
    port,
  );
}

// Exercise the Node request handler and real database without opening a port.
async function request(path: string, cookie = "", body?: unknown) {
  const posted = body !== undefined;
  const req = Object.assign(
    Readable.from(posted ? [Buffer.from(JSON.stringify(body))] : []),
    {
      method: posted ? "POST" : "GET",
      url: "/api/" + path,
      headers: { cookie, "content-type": "application/json" },
    },
  );
  const headers: Record<string, string> = {};
  let code = 0,
    response = "";
  const res = {
    setHeader(key: string, value: string) {
      headers[key] = value;
    },
    writeHead(status: number) {
      code = status;
    },
    end(data: string) {
      response = data;
    },
  };
  await api(
    req as unknown as IncomingMessage,
    res as unknown as ServerResponse,
    port,
  );
  return {
    code,
    headers,
    cookie: headers["Set-Cookie"]?.split(";")[0],
    data: JSON.parse(response),
  };
}
const account = (name: string) => ({
  display_name: name,
  email: name + "@example.test",
  password: randomUUID(),
  timezone: "Asia/Kolkata",
});
beforeAll(async () => {
  await startDB();
  await listenForRefresh();
});
afterAll(stopDB);

describe("Local API boundaries", () => {
  it("accepts same-origin POST only and checks Host", () => {
    const host = "127.0.0.1:5173",
      origin = "http://" + host;
    expect(originCheck(host, origin)).toBe(true);
    expect(originCheck("untrusted.test:5173", origin)).toBe(false);
    expect(originCheck(host)).toBe(false);
    expect(originCheck(host, "http://127.0.0.1:3000")).toBe(false);
    expect(originCheck(host, "null")).toBe(false);
  });
  it("keeps server-only files out of the asset middleware", () => {
    const allowed = (url: string) =>
      isLocalRequest(
        { method: "GET", url, headers: { host: "127.0.0.1:5173" } },
        5173,
      );
    expect(allowed("/src/main.tsx")).toBe(true);
    expect(allowed("/server/.env.local")).toBe(false);
    expect(allowed("/.local/postgres/PG_VERSION")).toBe(false);
    expect(allowed("/.git/config")).toBe(false);
  });
  it("rejects anonymous reads and invalid registrations", async () => {
    expect((await request("data")).code).toBe(401);
    expect(
      (await request("signup", "", { ...account("Mira"), password: "short" }))
        .code,
    ).toBe(400);
  });
  it("stores one-way credentials, expires sessions and denies credential table reads", async () => {
    const credentials = account("Casey");
    const { code, data, headers, cookie } = await request(
      "signup",
      "",
      credentials,
    );
    expect(code).toBe(200);
    expect(headers["Set-Cookie"]).toContain("HttpOnly; SameSite=Strict");
    expect(headers["Cache-Control"]).toBe("no-store");
    expect(data.user.email).toBe(credentials.email.toLowerCase());
    expect((await request("signup", "", credentials)).code).toBe(409);
    expect(
      (await request("login", "", { ...credentials, password: randomUUID() }))
        .code,
    ).toBe(401);
    const { rows } = await pool.query<{
      token_hash: string;
      password_hash: string;
    }>(
      "select token_hash,password_hash from auth.users u join auth.sessions s on s.user_id=u.id where u.id=$1",
      [data.user.id],
    );
    expect(rows[0].password_hash.includes(credentials.password)).toBe(false);
    expect(rows[0].token_hash === cookie.split("=")[1]).toBe(false);
    for (const table of ["auth.users", "auth.sessions"]) {
      await expect(
        asUser(data.user.id, "select * from " + table),
      ).rejects.toMatchObject({ code: "42501" });
    }
    expect((await request("session", cookie)).data.user.id).toBe(data.user.id);
    await request("logout", cookie, {});
    expect((await request("session", cookie)).data.user).toBeNull();
    const login = await request("login", "", credentials);
    expect(login.data.user.id).toBe(data.user.id);
    await pool.query(
      "update auth.sessions set expires_at=now() - interval '1 second' where user_id=$1",
      [data.user.id],
    );
    expect((await request("session", login.cookie)).data.user).toBeNull();
  });
  it("scopes task reads, notifications and mutations, with no review RPC directly exposed", async () => {
    const alex = await request("signup", "", account("Alex"));
    const sam = await request("signup", "", account("Sam"));
    const notified: string[] = [];
    const unsubscribe = await pool.listen("local_refresh", (id) =>
      notified.push(id),
    );
    const due = "2026-12-16";
    const created = await request("action", alex.cookie, {
      action: "create_task",
      data: { title: "Private", due_date: due },
    });
    expect(created.code).toBe(200);
    expect(notified).toEqual([alex.data.user.id]);
    await unsubscribe();
    const owner = (await request("data", alex.cookie)).data;
    expect(owner.tasks[0].due_date).toBe(due);
    expect(owner.profiles).toHaveLength(1);
    expect(owner.settings[0].timezone).toBe("Asia/Kolkata");
    const other = (await request("data", sam.cookie)).data;
    expect(other.tasks).toEqual([]);
    expect(other.task_history).toEqual([]);
    expect(other).not.toHaveProperty("space_invites");
    expect(
      (
        await request("action", sam.cookie, {
          action: "delete_task",
          data: { id: created.data.id, version: 1 },
        })
      ).code,
    ).toBe(400);
    for (const action of ["save_draft", "begin_review"]) {
      expect(
        (await request("action", sam.cookie, { action, data: {} })).code,
      ).toBe(400);
    }
  });
});

async function subscribe(cookie: string) {
  const req = { method: "GET", url: "/api/events", headers: { cookie } };
  const events: string[] = [];
  const res = Object.assign(new EventEmitter(), {
    headersSent: false,
    closed: false,
    setHeader() {},
    writeHead(code: number) {
      expect(code).toBe(200);
      res.headersSent = true;
    },
    write(event: string) {
      if (event.startsWith("data:")) events.push(event);
    },
    end() {
      res.closed = true;
      res.emit("close");
    },
  });
  await api(req as IncomingMessage, res as unknown as ServerResponse, port);
  return { events, res };
}

it("invalidates only affected sessions and disconnects revoked streams", async () => {
  const [owner, member, outsider] = await Promise.all(
    ["Kim", "Yu", "Lou"].map((name) => request("signup", "", account(name))),
  );
  const mutate = (
    cookie: string,
    action: string,
    data: Record<string, unknown>,
  ) => request("action", cookie, { action, data });
  const { id: space_id } = (
    await mutate(owner.cookie, "create_space", { name: "Test" })
  ).data;
  const { token } = (await mutate(owner.cookie, "invite", { space_id })).data;
  await mutate(member.cookie, "join", { token });
  const subscriptions = await Promise.all(
    [owner, member, outsider].map((x) => subscribe(x.cookie)),
  );
  const [a, b, c] = subscriptions;
  try {
    const message = {
      space_id,
      body: "Review my notes",
      client_message_id: randomUUID(),
    };
    expect((await mutate(member.cookie, "send", message)).code).toEqual(200);
    expect(a.events).toEqual(["data: refresh\n\n"]);
    expect(b.events).toEqual(a.events);
    expect(c.events).toHaveLength(0);
    await mutate(owner.cookie, "remove_member", {
      space_id,
      user_id: member.data.user.id,
    });
    expect(b.events).toHaveLength(2);
    await mutate(owner.cookie, "send", {
      ...message,
      client_message_id: randomUUID(),
    });
    expect(a.events).toHaveLength(3);
    expect(b.events).toHaveLength(2);
    expect(c.events).toHaveLength(0);
    await request("logout", owner.cookie, {});
    expect(a.res.closed).toBe(true);
    expect(b.res.closed).toBe(false);
  } finally {
    subscriptions.forEach(({ res }) => res.end());
  }
});

it("requires authenticated space membership and rejects client-provided review context", async () => {
  const [member, outsider] = await Promise.all(
    ["Avery", "June"].map((name) => request("signup", "", account(name))),
  );
  const { id: space_id } = (
    await request("action", member.cookie, {
      action: "create_space",
      data: { name: "Private conversation" },
    })
  ).data;
  expect((await request("analyze", "", { space_id })).code).toBe(401);
  expect((await request("analyze", outsider.cookie, { space_id })).code).toBe(
    403,
  );
  expect(
    (
      await request("analyze", member.cookie, {
        space_id,
        context: "Untrusted client context",
      })
    ).code,
  ).toBe(400);
  expect(
    (await request("analyze", member.cookie, { space_id: randomUUID() })).code,
  ).toBe(403);
});

it("keeps chat and tasks usable after provider configuration errors and review rate limits", async () => {
  const { cookie } = await request("signup", "", account("Ira"));
  const { id: space_id } = (
    await request("action", cookie, {
      action: "create_space",
      data: { name: "Study group" },
    })
  ).data;
  const network = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected external request"));
  try {
    const sent = await request("action", cookie, {
      action: "send",
      data: {
        space_id,
        body: "I will review chapter 1.",
        client_message_id: randomUUID(),
      },
    });
    expect(sent.code).toBe(200);
    const review = await request("analyze", cookie, { space_id });
    expect(review.code).toBe(503);
    expect(review.data.error).toMatch(/model and API key/);
    for (let i = 1; i < 3; i++) {
      expect((await request("analyze", cookie, { space_id })).code).toBe(503);
    }
    const quota = await request("analyze", cookie, { space_id });
    expect(quota.code).toBe(429);
    expect(quota.data.error).toMatch(/minute/);
    expect(network).not.toHaveBeenCalled();
    const followUp = await request("action", cookie, {
      action: "send",
      data: {
        space_id,
        body: "I have the book.",
        client_message_id: randomUUID(),
      },
    });
    expect(followUp.code).toBe(200);
    const added = await request("action", cookie, {
      action: "create_task",
      data: { title: "Continue working" },
    });
    expect(added.code).toEqual(200);
    const current = (await request("data", cookie)).data;
    expect(current.messages).toHaveLength(2);
    expect(current.tasks).toHaveLength(1);
    expect(current.ai_suggestions).toEqual([]);
  } finally {
    network.mockRestore();
  }
});

it("keeps a dismissed suggestion closed through reanalysis and separates fresh evidence (fixture model)", async () => {
  const { cookie, data } = await request("signup", "", account("Parker"));
  const rpc = (action: string, payload: Record<string, unknown>) =>
    actionAs(data.user.id, action, payload);
  const mutate = async (action: string, payload: Record<string, unknown>) => {
    const result = await request("action", cookie, { action, data: payload });
    expect(result.code, action).toBe(200);
    return result.data;
  };
  const { id: space_id } = await mutate("create_space", { name: "Follow-up" });
  const send = (body: string) =>
    mutate("send", { space_id, body, client_message_id: randomUUID() });
  const first = await send("I'll draft the agenda by 2030-12-17.");
  const review = (
    title: string,
    due_date: string,
    evidence_message_ids: string[],
  ) =>
    analyze(space_id, rpc, {}, async () => ({
      suggestions: [
        {
          kind: "new_task",
          title,
          due_date,
          evidence_message_ids,
          assignee_id: data.user.id,
          target_task_id: null,
          base_version: null,
          changed_fields: [],
          description: null,
          ambiguity: null,
          rationale: "Parker agreed to draft the agenda.",
        },
      ],
    }));
  expect((await review("Draft agenda", "2030-12-17", [first.id])).saved).toBe(
    1,
  );
  const draft = (await request("data", cookie)).data.ai_suggestions[0];
  await mutate("dismiss", { id: draft.id });
  expect(
    await review("Write meeting agenda", "2030-12-17", [first.id]),
  ).toEqual({
    saved: 0,
    skipped: 0,
    duplicates: 1,
    dismissed: 1,
  });
  const second = await send("I'll draft the agenda by 2030-12-19 instead.");
  expect(
    (await review("Draft agenda", "2030-12-19", [first.id, second.id])).saved,
  ).toBe(1);
  const current = (await request("data", cookie)).data;
  expect(current.ai_suggestions).toHaveLength(2);
  expect(current.ai_suggestions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: draft.id, status: "dismissed" }),
      expect.objectContaining({
        status: "draft",
        after_dismissal: true,
        proposed_payload: expect.objectContaining({ due_date: "2030-12-19" }),
        evidence_message_ids: expect.arrayContaining([first.id, second.id]),
      }),
    ]),
  );
  expect(current.tasks).toHaveLength(0);
});

it("links both revisions to persisted messages and commits only after the assignee decides (fixture model)", async () => {
  const [requester, worker] = await Promise.all(
    ["Jo", "Ali"].map((name) => request("signup", "", account(name))),
  );
  const mutate = async (
    cookie: string,
    action: string,
    data: Record<string, unknown>,
  ) => {
    const result = await request("action", cookie, { action, data });
    expect(result.code, action).toBe(200);
    return result.data;
  };
  const { id: space_id } = await mutate(requester.cookie, "create_space", {
    name: "Build group",
  });
  const { token } = await mutate(requester.cookie, "invite", { space_id });
  await mutate(worker.cookie, "join", { token });
  await mutate(requester.cookie, "create_task", { title: "Private reminder" });
  const read = async (): Promise<Data> =>
    (await request("data", worker.cookie)).data;
  const send = (body: string) =>
    mutate(worker.cookie, "send", {
      space_id,
      body,
      client_message_id: randomUUID(),
    });
  const rpc = (action: string, data: Record<string, unknown>) =>
    actionAs(requester.data.user.id, action, data);

  const first = await send("I will finish the backend by 2030-12-17.");
  const fixture = {
    kind: "new_task",
    title: "Finish backend",
    assignee_id: worker.data.user.id,
    due_date: "2030-12-17",
    description: null,
    changed_fields: [],
    target_task_id: null,
    base_version: null,
    evidence_message_ids: [first.id],
    rationale: "Ali agreed to finish the backend.",
    ambiguity: null,
  };
  const initial = await analyze(space_id, rpc, {}, async ({ user }) => {
    expect(user).not.toContain("Private reminder");
    expect(JSON.parse(user).messages[0].id).toBe(first.id);
    return { suggestions: [fixture] };
  });
  expect(initial.saved).toBe(1);
  const draft = (await read()).ai_suggestions[0];
  expect(draft.evidence_message_ids).toEqual([first.id]);
  await mutate(requester.cookie, "submit", { id: draft.id });
  expect((await read()).tasks).toHaveLength(0);
  expect(
    (
      await request("action", requester.cookie, {
        action: "approve",
        data: { id: draft.id },
      })
    ).code,
  ).toBe(400);
  await mutate(worker.cookie, "approve", { id: draft.id });
  const task = (await read()).tasks[0];
  expect(task.due_date).toBe("2030-12-17");

  const second = await send("Can we move the backend deadline to 2030-12-19?");
  const revised = await analyze(space_id, rpc, {}, async ({ user }) => {
    const active = JSON.parse(user).tasks;
    expect(active).toHaveLength(1);
    expect(active[0].evidence_message_ids).toEqual([first.id]);
    return {
      suggestions: [
        {
          ...fixture,
          kind: "change_task",
          assignee_id: null,
          target_task_id: task.id,
          base_version: task.version,
          due_date: "2030-12-19",
          changed_fields: ["due_date"],
          evidence_message_ids: [second.id],
          rationale: "Ali requested a two-day extension.",
        },
      ],
    };
  });
  expect(revised.saved).toBe(1);
  const change = (await read()).ai_suggestions.find(
    (s) => s.kind === "change_task",
  )!;
  await mutate(requester.cookie, "submit", { id: change.id });
  expect((await read()).tasks[0].due_date).toBe("2030-12-17");
  await mutate(worker.cookie, "approve", { id: change.id });
  const current = await read();
  expect(current.tasks).toHaveLength(1);
  expect(current.tasks[0]).toMatchObject({
    id: task.id,
    version: 2,
    due_date: "2030-12-19",
  });
  expect(current.task_history).toHaveLength(2);
  const history = current.task_history.find(
    (h) => h.suggestion_id === change.id,
  )!;
  expect(history.before_state?.due_date).toBe("2030-12-17");
  expect(history.after_state.due_date).toBe("2030-12-19");
  expect(history.evidence_message_ids).toEqual([second.id]);
});
