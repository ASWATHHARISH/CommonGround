// The bootstrap user only provisions fixtures and simulates invite expiry.
// Application operations use the authenticated role with distinct subject claims.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startDB, stopDB, pool, asUser } from "../../server/db";

const alex = randomUUID(),
  sam = randomUUID(),
  mira = randomUUID();
beforeAll(async () => {
  await startDB();
  for (const [id, display_name] of [
    [alex, "Alex"],
    [sam, "Sam"],
    [mira, "Mira"],
  ]) {
    await pool.query(
      "insert into auth.users(id,raw_user_meta_data) values ($1,$2)",
      [id, JSON.stringify({ display_name, timezone: "Asia/Kolkata" })],
    );
  }
}, 30000);
afterAll(stopDB);
type Row = {
  id: string;
  version: number;
  space_id: string;
  status: string;
  token: string;
  approved_task_id: string;
  messages: { id: string; body: string }[];
  members: { id: string }[];
  tasks: { id: string }[];
};
async function act(uid: string, action: string, fields: object = {}) {
  return (
    await asUser<{ result: Row }>(
      uid,
      "select public.cg_action($1,$2) as result",
      [action, JSON.stringify(fields)],
    )
  ).rows[0].result;
}
async function rows(uid: string, query: string, parameters: unknown[] = []) {
  return (await asUser(uid, query, parameters)).rows;
}

describe("Personal tasks", () => {
  it("allows private settings and denies direct table writes and unknown subjects", async () => {
    await act(alex, "profile", {
      display_name: "Alex",
      timezone: "Pacific/Auckland",
    });
    expect(await rows(alex, "select * from settings")).toEqual([
      { id: alex, timezone: "Pacific/Auckland" },
    ]);
    expect(
      await rows(sam, "select * from profiles where id=$1", [alex]),
    ).toHaveLength(0);
    expect(await rows(mira, "select id from sync_events")).toEqual([
      { id: mira },
    ]);
    await expect(
      act(alex, "profile", { display_name: "Alex", timezone: "No/Zone" }),
    ).rejects.toThrow(/time zone/);
    await expect(
      asUser(sam, "update profiles set display_name='X' where id=$1", [alex]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      act(randomUUID(), "create_task", { title: "X" }),
    ).rejects.toThrow(/Sign in/);
    await expect(
      asUser(mira, "select cg_private.account_action('create_task','{}')"),
    ).rejects.toThrow(/permission denied/);
  });
  it("keeps tasks, subtasks and history private; accepts edits and rejects lost updates", async () => {
    const task = await act(alex, "create_task", {
      title: "Read",
      due_date: "2028-02-29",
      priority: "high",
      subtasks: [{ title: "Part 1" }],
    });
    expect(task).toMatchObject({
      assignee_id: alex,
      version: 1,
      due_date: "2028-02-29",
      space_id: null,
    });
    for (const table of ["tasks", "subtasks", "task_history"]) {
      expect(await rows(sam, "select * from " + table)).toHaveLength(0);
      expect(await rows(alex, "select * from " + table)).toHaveLength(1);
    }
    const ref = { id: task.id, version: 1 };
    await expect(
      act(sam, "update_task", { ...ref, title: "New" }),
    ).rejects.toThrow(/available/);
    await expect(act(mira, "delete_task", ref)).rejects.toThrow(/available/);
    await expect(
      act(alex, "update_task", { ...ref, assignee_id: sam }),
    ).rejects.toThrow(/reassign/);
    await expect(
      act(alex, "update_task", { ...ref, space_id: randomUUID() }),
    ).rejects.toThrow(/move/);
    await expect(
      act(alex, "update_task", { ...ref, due_date: "2025-02-29" }),
    ).rejects.toThrow();
    await expect(
      act(alex, "update_task", { ...ref, due_date: "tomorrow" }),
    ).rejects.toThrow();
    await expect(
      act(alex, "update_task", { ...ref, subtasks: [{ title: "" }] }),
    ).rejects.toThrow();
    expect(
      await act(alex, "update_task", {
        ...ref,
        title: "Read chapter",
        subtasks: [{ title: "Part 1", completed: true }],
        due_date: null,
      }),
    ).toMatchObject({ version: 2, due_date: null });
    await expect(act(alex, "update_task", ref)).rejects.toThrow(/changed/);
    const done = await act(alex, "toggle_task", {
      ...ref,
      version: 2,
      completed: true,
    });
    expect(done).toMatchObject({
      status: "completed",
      version: 3,
      completed_at: expect.any(String),
    });
    expect(
      await act(alex, "toggle_task", { ...ref, version: 3, completed: false }),
    ).toMatchObject({ status: "open", version: 4, completed_at: null });
    const history = await rows(
      alex,
      "select after_state from task_history order by (after_state->>'version')::int",
    );
    expect(history).toHaveLength(4);
    expect(history[1]).toMatchObject({
      after_state: {
        version: 2,
        subtasks: [{ title: "Part 1", completed: true }],
      },
    });
    await act(alex, "delete_task", { ...ref, version: 4 });
    for (const table of ["tasks", "subtasks", "task_history"]) {
      expect(await rows(alex, "select * from " + table)).toHaveLength(0);
    }
  });
});

async function pair() {
  const { id: space_id } = await act(alex, "create_space", {
    name: "Study circle",
  });
  const { token } = await act(alex, "invite", { space_id });
  expect(token).toMatch(/^[a-f\d]{64}$/);
  expect(await act(sam, "join", { token })).toEqual({ space_id });
  return { space_id, token };
}
const message = (space_id: string, body: string) => ({
  space_id,
  body,
  client_message_id: randomUUID(),
});

describe("Shared spaces", () => {
  it("checks role, token, expiry and replay; keeps membership and tokens private", async () => {
    const { space_id, token } = await pair();
    await expect(act(mira, "join", { token })).rejects.toThrow(/valid/);
    await expect(act(mira, "join", { token: "bad" })).rejects.toThrow(/valid/);
    await expect(act(sam, "invite", { space_id })).rejects.toThrow(/access/);
    await expect(
      act(mira, "create_task", { space_id, title: "X" }),
    ).rejects.toThrow(/access/);
    await expect(
      asUser(mira, "insert into space_members values ($1,$2,'owner',now())", [
        space_id,
        mira,
      ]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      act(sam, "remove_member", { space_id, user_id: alex }),
    ).rejects.toThrow(/access/);
    await expect(
      act(alex, "remove_member", { space_id, user_id: alex }),
    ).rejects.toThrow(/owner/);
    await expect(asUser(alex, "select * from space_invites")).rejects.toThrow(
      /permission denied/,
    );
    const expiring = await act(alex, "invite", { space_id });
    // Fixture setup only. Move the server clock boundary without waiting a day.
    await pool.query(
      "update space_invites set expires_at=now()-interval '1 minute' where space_id=$1",
      [space_id],
    );
    await expect(act(mira, "join", { token: expiring.token })).rejects.toThrow(
      /valid/,
    );
    expect(await rows(mira, "select * from spaces")).toEqual([]);
    expect(await rows(mira, "select * from space_members")).toEqual([]);
    expect(
      await rows(sam, "select * from profiles where id=$1", [alex]),
    ).toHaveLength(1);
    expect(
      await rows(sam, "select * from settings where id=$1", [alex]),
    ).toHaveLength(0);
  });
  it("deduplicates retries by sender, validates links and denies outsiders", async () => {
    const { space_id } = await pair();
    const draft = message(space_id, "Hi Sam");
    const posted = await act(alex, "send", { ...draft, sender_id: mira });
    expect(await act(alex, "send", draft)).toMatchObject({
      id: posted.id,
      sender_id: alex,
    });
    await expect(
      act(alex, "send", { ...draft, body: "Other" }),
    ).rejects.toThrow(/already used/);
    await expect(act(mira, "send", draft)).rejects.toThrow(/access/);
    expect(
      await rows(sam, "select * from messages where space_id=$1", [space_id]),
    ).toHaveLength(1);
    await act(sam, "send", { ...draft, body: "Hi Alex" });
    expect(
      await rows(alex, "select * from messages where space_id=$1", [space_id]),
    ).toHaveLength(2);
    const link = {
      space_id,
      title: "Sources",
      url: "https://example.org/a?b=1",
    };
    expect(await act(sam, "resource", link)).toMatchObject({
      ...link,
      created_by: sam,
    });
    for (const url of [
      "javascript:alert(1)",
      "file:///etc",
      "https://",
      "https://a@b.c",
      "http://bad..test",
      "https://example.org:99999",
    ]) {
      await expect(act(alex, "resource", { ...link, url })).rejects.toThrow();
    }
    await expect(act(mira, "resource", link)).rejects.toThrow(/access/);
    expect(await rows(mira, "select * from resources")).toEqual([]);
    expect(await rows(mira, "select * from messages")).toEqual([]);
  });
  it("requires self-assignment, preserves audit history and revokes access immediately", async () => {
    const { space_id } = await pair();
    const fields = {
      space_id,
      title: "Study",
      assignee_id: sam,
      subtasks: [{ title: "Review" }],
    };
    await expect(act(alex, "create_task", fields)).rejects.toThrow(/confirm/);
    const task = await act(sam, "create_task", fields);
    const ref = { id: task.id, version: 1 };
    expect(
      await rows(alex, "select * from tasks where id=$1", [task.id]),
    ).toHaveLength(1);
    await expect(
      act(alex, "update_task", { ...ref, title: "Other" }),
    ).rejects.toThrow(/available/);
    await expect(
      act(sam, "update_task", { ...ref, assignee_id: alex }),
    ).rejects.toThrow(/reassign/);
    await expect(
      act(alex, "remove_member", { space_id, user_id: sam }),
    ).rejects.toThrow(/open tasks/);
    for (const table of ["tasks", "subtasks", "task_history"]) {
      expect(await rows(mira, "select * from " + table)).toHaveLength(0);
      await expect(asUser(sam, "delete from " + table)).rejects.toThrow(
        /permission denied/,
      );
    }
    await act(sam, "toggle_task", { ...ref, completed: true });
    const leftover = await act(alex, "invite", { space_id });
    const before = await rows(sam, "select changed_at from sync_events");
    await act(alex, "remove_member", { space_id, user_id: sam });
    expect(await rows(sam, "select changed_at from sync_events")).not.toEqual(
      before,
    );
    expect(
      await rows(sam, "select * from spaces where id=$1", [space_id]),
    ).toHaveLength(0);
    expect(
      await rows(sam, "select * from tasks where id=$1", [task.id]),
    ).toHaveLength(0);
    expect(
      await rows(alex, "select * from task_history where task_id=$1", [
        task.id,
      ]),
    ).toHaveLength(3);
    await expect(act(sam, "join", { token: leftover.token })).rejects.toThrow(
      /valid/,
    );
    await expect(act(sam, "send", message(space_id, "Again"))).rejects.toThrow(
      /access/,
    );
  });
});

// Synthetic extraction fixtures, never used by the app or model adapter.
const commitment = (space_id: string, evidence: string[]) => ({
  space_id,
  kind: "new_task",
  title: "Draft outline",
  description: "Research",
  assignee_id: sam,
  due_date: "2028-03-01",
  changed_fields: [],
  evidence_message_ids: evidence,
  rationale: "Sam volunteered",
  ambiguity: null,
  target_task_id: null,
  base_version: null,
});
const update = (space_id: string, id: string, version = 1) => ({
  space_id,
  kind: "change_task",
  target_task_id: id,
  base_version: version,
  due_date: "2028-03-05",
});

describe("Living Plans", () => {
  it("keeps original chat fields separate from requester edits through approval and history", async () => {
    const { space_id } = await pair();
    const quote = "I will draft the outline by 2028-03-01.";
    const source = await act(sam, "send", message(space_id, quote));
    await act(alex, "begin_review", { space_id });
    const fields = {
      ...commitment(space_id, [source.id]),
      rationale: "Sam promised March 1.",
    };
    const draft = await act(alex, "save_draft", {
      ...fields,
      edited_by: mira,
      original_payload: { due_date: "2099-01-01" },
    });
    const original = {
      title: fields.title,
      due_date: fields.due_date,
      rationale: fields.rationale,
      assignee_id: sam,
    };
    expect(draft).toMatchObject({
      original_payload: original,
      proposed_payload: original,
      edited_by: null,
    });
    const ref = { id: draft.id };
    expect(
      await act(alex, "edit_draft", { ...ref, due_date: fields.due_date }),
    ).toMatchObject({ edited_by: null, proposed_payload: original });
    await expect(
      act(sam, "edit_draft", { ...ref, due_date: null }),
    ).rejects.toThrow();
    const edited = await act(alex, "edit_draft", {
      ...ref,
      due_date: "2028-03-04",
      edited_by: sam,
      original_payload: { due_date: "2028-03-04" },
      evidence_message_ids: [randomUUID()],
      rationale: "Sam promised March 4.",
    });
    const expected = {
      original_payload: original,
      edited_by: alex,
      evidence_message_ids: [source.id],
      proposed_payload: {
        due_date: "2028-03-04",
        rationale: expect.stringMatching(/edited/i),
      },
    };
    expect(edited).toMatchObject(expected);
    expect(
      await act(alex, "edit_draft", { ...ref, description: "Human note" }),
    ).toMatchObject(expected);
    await expect(
      asUser(
        alex,
        "update ai_suggestions set original_payload=null, edited_by=null where id=$1",
        [draft.id],
      ),
    ).rejects.toThrow(/permission denied/);
    expect(await act(alex, "submit", ref)).toMatchObject(expected);
    const approved = await act(sam, "approve", ref);
    expect(approved).toMatchObject({ ...expected, status: "approved" });
    expect(
      await rows(
        sam,
        `
      select h.after_state->>'due_date' as confirmed_date,
             s.original_payload->>'due_date' as initial_date,
             s.edited_by, m.body
        from task_history h join ai_suggestions s on h.suggestion_id=s.id
        join messages m on m.id=any(h.evidence_message_ids)
        where h.task_id=$1`,
        [approved.approved_task_id],
      ),
    ).toEqual([
      {
        confirmed_date: "2028-03-04",
        initial_date: "2028-03-01",
        edited_by: alex,
        body: quote,
      },
    ]);
    expect(
      await rows(mira, "select * from ai_suggestions where id=$1", [draft.id]),
    ).toEqual([]);
  });

  it("records human changes to a proposed deadline separately from the plan and original extraction", async () => {
    const { space_id } = await pair();
    const task = await act(sam, "create_task", {
      space_id,
      title: "Outline",
      due_date: "2028-03-01",
    });
    const msg = await act(
      sam,
      "send",
      message(space_id, "Move the outline to 2028-03-05."),
    );
    await act(alex, "begin_review", { space_id });
    const { id } = await act(alex, "save_draft", {
      ...commitment(space_id, [msg.id]),
      ...update(space_id, task.id),
      changed_fields: ["due_date"],
      rationale: "Sam requested March 5.",
    });
    const edited = await act(alex, "edit_draft", { id, due_date: null });
    expect(edited).toMatchObject({
      edited_by: alex,
      original_payload: {
        due_date: "2028-03-05",
        rationale: "Sam requested March 5.",
      },
      proposed_payload: {
        due_date: null,
        rationale: expect.stringMatching(/edited/i),
      },
    });
    await act(alex, "submit", { id });
    expect(
      await rows(sam, "select due_date from tasks where id=$1", [task.id]),
    ).toEqual([{ due_date: "2028-03-01" }]);
    await act(sam, "approve", { id });
    expect(
      await rows(sam, "select due_date,version from tasks where id=$1", [
        task.id,
      ]),
    ).toEqual([{ due_date: null, version: 2 }]);
  });

  it("leaves dismissed evidence closed despite edits, reordered citations and regenerated wording", async () => {
    const { space_id } = await pair();
    const a = await act(
      sam,
      "send",
      message(space_id, "I will draft the outline."),
    );
    const b = await act(sam, "send", message(space_id, "Due 2028-03-01."));
    const unrelated = await act(alex, "send", message(space_id, "Thank you."));
    const fields = commitment(space_id, [a.id, b.id]);
    await act(alex, "begin_review", { space_id });
    const { id } = await act(alex, "save_draft", fields);
    await act(alex, "edit_draft", { id, due_date: "2028-03-03" });
    await act(alex, "submit", { id });
    await act(alex, "dismiss", { id });
    await act(sam, "begin_review", { space_id });
    const closed = { id, duplicate: true, status: "dismissed" };
    expect(await act(sam, "save_draft", fields)).toMatchObject(closed);
    for (const ids of [[b.id, a.id], [a.id], [a.id, b.id, unrelated.id]]) {
      expect(
        await act(sam, "save_draft", {
          ...commitment(space_id, ids),
          title: "Prepare the presentation outline",
          rationale: "Different wording from a second review.",
        }),
      ).toMatchObject(closed);
    }
    expect(
      await rows(
        sam,
        "select id,status from ai_suggestions where space_id=$1",
        [space_id],
      ),
    ).toEqual([{ id, status: "dismissed" }]);
    expect(
      await rows(sam, "select * from tasks where space_id=$1", [space_id]),
    ).toEqual([]);

    const later = await act(
      sam,
      "send",
      message(space_id, "I will draft the outline by 2028-03-07 instead."),
    );
    await act(sam, "begin_review", { space_id });
    const fresh = await act(sam, "save_draft", {
      ...commitment(space_id, [a.id, later.id]),
      due_date: "2028-03-07",
      rationale: "Sam confirmed a new deadline in the later message.",
    });
    expect(fresh.id).not.toBe(id);
    expect(fresh).toMatchObject({
      status: "draft",
      after_dismissal: true,
      proposed_payload: { due_date: "2028-03-07" },
      evidence_message_ids: expect.arrayContaining([later.id]),
    });
    expect(await act(sam, "save_draft", fields)).toMatchObject(closed);
    expect(
      await rows(sam, "select status from ai_suggestions where id=$1", [id]),
    ).toEqual([{ status: "dismissed" }]);
  });

  it("distinguishes new standalone evidence from unrelated promises after a dismissal", async () => {
    const { space_id } = await pair();
    const say = async (body: string) =>
      (await act(sam, "send", message(space_id, body))).id;
    const old = await say("I will draft the outline by 2028-03-01.");
    const other = await say("I will edit the interview notes.");
    await act(alex, "begin_review", { space_id });
    const { id } = await act(alex, "save_draft", commitment(space_id, [old]));
    await act(alex, "dismiss", { id });
    const offTopic = await act(alex, "send", message(space_id, "Great!"));
    const recent = await say("I will draft the outline by 2028-03-08.");
    await act(alex, "begin_review", { space_id });
    expect(
      await act(alex, "save_draft", commitment(space_id, [old, offTopic.id])),
    ).toMatchObject({ id, duplicate: true, status: "dismissed" });
    expect(
      await act(alex, "save_draft", {
        ...commitment(space_id, [other]),
        title: "Edit interview notes",
        due_date: null,
        after_dismissal: true,
      }),
    ).toMatchObject({ status: "draft", after_dismissal: false });
    expect(
      await act(alex, "save_draft", {
        ...commitment(space_id, [recent]),
        due_date: "2028-03-08",
        after_dismissal: false,
      }),
    ).toMatchObject({ status: "draft", after_dismissal: true });
  });

  it("returns the closed manual request on an identical retry and accepts a different date", async () => {
    const { space_id } = await pair();
    const fields = {
      space_id,
      title: "Check venue capacity",
      kind: "new_task",
      assignee_id: sam,
      due_date: "2028-03-01",
    };
    const { id } = await act(alex, "propose", fields);
    await act(alex, "dismiss", { id });
    expect(await act(alex, "propose", fields)).toMatchObject({
      id,
      status: "dismissed",
      duplicate: true,
    });
    expect(
      await rows(
        sam,
        "select id,status from ai_suggestions where space_id=$1",
        [space_id],
      ),
    ).toEqual([{ id, status: "dismissed" }]);
    const changed = await act(alex, "propose", {
      ...fields,
      due_date: "2028-03-03",
    });
    expect(changed.id).not.toBe(id);
    expect(changed).toMatchObject({
      status: "pending",
      origin: "manual",
      original_payload: null,
      edited_by: null,
    });
  });

  it("bounds context, isolates spaces and rate-limits per caller", async () => {
    const { space_id } = await pair();
    const other = (await pair()).space_id;
    const otherMsg = await act(alex, "send", message(other, "No leak"));
    await act(alex, "create_task", { title: "Not shared" });
    const unrelated = await act(alex, "create_task", {
      title: "Other project",
      space_id: other,
    });
    const task = await act(alex, "create_task", { title: "Visible", space_id });
    for (let i = 0; i < 5; i++)
      await act(alex, "send", message(space_id, String(i).repeat(3500)));
    const current = await act(sam, "send", message(space_id, "Latest"));
    await expect(act(mira, "begin_review", { space_id })).rejects.toThrow(
      /access/,
    );
    const context = await act(alex, "begin_review", { space_id });
    expect(context.messages.map((m) => m.body[0])).toEqual([
      "2",
      "3",
      "4",
      "L",
    ]);
    expect(context.tasks.map((t) => t.id)).toEqual([task.id]);
    expect(context.members.map((m) => m.id).sort()).toEqual([alex, sam].sort());
    await expect(
      act(alex, "save_draft", commitment(space_id, [otherMsg.id])),
    ).rejects.toThrow(/evidence/);
    await expect(
      act(alex, "save_draft", {
        ...commitment(space_id, [current.id]),
        ...update(space_id, unrelated.id),
        changed_fields: ["due_date"],
      }),
    ).rejects.toThrow(/evidence/);
    await expect(
      act(alex, "save_draft", {
        ...commitment(space_id, [current.id]),
        assignee_id: mira,
      }),
    ).rejects.toThrow(/active member/);
    await expect(
      act(sam, "save_draft", commitment(space_id, [current.id])),
    ).rejects.toThrow(/evidence/);
    for (let i = 0; i < 2; i++) await act(alex, "begin_review", { space_id });
    await expect(act(alex, "begin_review", { space_id })).rejects.toThrow(
      /limit/,
    );
    expect(
      (await act(sam, "begin_review", { space_id })).messages,
    ).toHaveLength(4);
  });
  it("deduplicates drafts, locks submission, handles simultaneous retries and audits a confirmed change", async () => {
    const { space_id } = await pair();
    const a = await act(
      sam,
      "send",
      message(space_id, "I will draft the outline"),
    );
    const b = await act(sam, "send", message(space_id, "Due 2028-03-01"));
    const fixture = commitment(space_id, [a.id, b.id]);
    await act(alex, "begin_review", { space_id });
    const { id } = await act(alex, "save_draft", fixture);
    expect(
      await act(alex, "save_draft", {
        ...fixture,
        title: "  DRAFT  outline ",
        rationale: "Second output",
        evidence_message_ids: [b.id, a.id],
      }),
    ).toMatchObject({ id, duplicate: true, status: "draft" });
    await expect(act(sam, "approve", { id })).rejects.toThrow(/before/);
    await expect(
      act(sam, "edit_draft", { id, title: "Edit" }),
    ).rejects.toThrow();
    await expect(act(sam, "submit", { id })).rejects.toThrow(/requester/);
    expect(
      await act(alex, "edit_draft", { id, title: "Outline the presentation" }),
    ).toMatchObject({
      proposed_payload: { title: "Outline the presentation", assignee_id: sam },
    });
    expect(await act(alex, "submit", { id })).toMatchObject({
      status: "pending",
    });
    await expect(
      act(alex, "edit_draft", { id, title: "Edit" }),
    ).rejects.toThrow(/draft/);
    await expect(act(alex, "approve", { id })).rejects.toThrow(/responsible/);
    await expect(act(mira, "approve", { id })).rejects.toThrow(/access/);
    expect(
      await rows(sam, "select * from tasks where space_id=$1", [space_id]),
    ).toHaveLength(0);
    const [approved, retry] = await Promise.all([
      act(sam, "approve", { id }),
      act(sam, "approve", { id }),
    ]);
    expect(approved).toMatchObject({
      status: "approved",
      approved_task_id: expect.any(String),
    });
    expect(retry.approved_task_id).toEqual(approved.approved_task_id);
    expect(await act(alex, "save_draft", fixture)).toMatchObject({
      id,
      duplicate: true,
      status: "approved",
    });
    const target = approved.approved_task_id;
    expect(
      await rows(sam, "select * from tasks where space_id=$1", [space_id]),
    ).toHaveLength(1);
    expect(
      await rows(sam, "select * from task_history where task_id=$1", [target]),
    ).toHaveLength(1);
    const change = await act(
      sam,
      "send",
      message(space_id, "Move the outline to 2028-03-05."),
    );
    await act(alex, "begin_review", { space_id });
    const proposal = {
      ...fixture,
      ...update(space_id, target),
      changed_fields: ["due_date"],
      evidence_message_ids: [change.id],
      assignee_id: null,
    };
    const draft = await act(alex, "save_draft", proposal);
    await act(alex, "submit", { id: draft.id });
    const current = async () =>
      (
        await rows(sam, "select to_jsonb(t) as task from tasks t where id=$1", [
          target,
        ])
      )[0];
    expect(await current()).toMatchObject({
      task: { due_date: "2028-03-01", version: 1 },
    });
    await act(sam, "approve", { id: draft.id });
    expect(await current()).toMatchObject({
      task: {
        due_date: "2028-03-05",
        version: 2,
        assignee_id: sam,
        title: "Outline the presentation",
      },
    });
    const history = await rows(
      sam,
      "select * from task_history where task_id=$1 order by (after_state->>'version')::int",
      [target],
    );
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({
      actor_id: sam,
      suggestion_id: draft.id,
      evidence_message_ids: [change.id],
      before_state: { due_date: "2028-03-01" },
      after_state: { due_date: "2028-03-05" },
    });
    for (const table of [
      "ai_suggestions",
      "suggestion_approvals",
      "task_history",
    ]) {
      expect(await rows(mira, "select * from " + table)).toEqual([]);
      await expect(asUser(sam, "delete from " + table)).rejects.toThrow(
        /permission denied/,
      );
    }
  });
  it("requires both owners and distinguishes an absent deadline from an explicit clear", async () => {
    const { space_id } = await pair();
    const task = await act(sam, "create_task", {
      title: "Edit",
      space_id,
      due_date: "2028-03-01",
    });
    const msg = await act(
      alex,
      "send",
      message(space_id, "I can take on the editing."),
    );
    await act(alex, "begin_review", { space_id });
    const fields = {
      ...commitment(space_id, [msg.id]),
      ...update(space_id, task.id),
      changed_fields: ["assignee_id"],
      due_date: null,
      assignee_id: alex,
    };
    const draft = await act(alex, "save_draft", fields);
    expect(draft).toMatchObject({
      required_approvers: [sam, alex],
      proposed_payload: { due_date: "2028-03-01" },
    });
    const ref = { id: draft.id };
    await act(alex, "submit", ref);
    expect(await act(alex, "approve", ref)).toMatchObject({
      status: "pending",
    });
    expect(await act(alex, "approve", ref)).toMatchObject({
      status: "pending",
    });
    await expect(act(alex, "reject", ref)).rejects.toThrow(/recorded/);
    const current = async () =>
      (
        await rows(sam, "select to_jsonb(t) as task from tasks t where id=$1", [
          task.id,
        ])
      )[0];
    expect(await current()).toMatchObject({
      task: { assignee_id: sam, version: 1 },
    });
    expect(await act(sam, "approve", ref)).toMatchObject({
      status: "approved",
    });
    expect(await current()).toMatchObject({
      task: { assignee_id: alex, due_date: "2028-03-01", version: 2 },
    });
    const clear = await act(
      alex,
      "send",
      message(space_id, "Remove the editing deadline."),
    );
    await act(alex, "begin_review", { space_id });
    const clearFields = {
      ...fields,
      base_version: 2,
      evidence_message_ids: [clear.id],
      changed_fields: ["due_date"],
    };
    await expect(
      act(alex, "save_draft", { ...clearFields, due_date: undefined }),
    ).rejects.toThrow(/explicit/);
    await expect(
      act(alex, "save_draft", { ...clearFields, due_date: "2028-03-01" }),
    ).rejects.toThrow(/No change/);
    const drop = await act(alex, "save_draft", clearFields);
    await act(alex, "submit", { id: drop.id });
    await act(alex, "approve", { id: drop.id });
    expect(await current()).toMatchObject({
      task: { assignee_id: alex, due_date: null, version: 3 },
    });
  });
  it("keeps ambiguity non-actionable; supports dismissal without revival", async () => {
    const { space_id } = await pair();
    const m = await act(sam, "send", message(space_id, "Maybe next week?"));
    await act(sam, "begin_review", { space_id });
    const uncertain = {
      ...commitment(space_id, [m.id]),
      kind: "clarification",
      assignee_id: null,
      due_date: null,
      ambiguity: "Which day?",
    };
    const { id } = await act(sam, "save_draft", uncertain);
    await expect(act(sam, "submit", { id })).rejects.toThrow(/Clarify/);
    await expect(act(alex, "dismiss", { id })).rejects.toThrow(/requester/);
    await act(sam, "dismiss", { id });
    expect(await act(sam, "save_draft", uncertain)).toMatchObject({
      duplicate: true,
      status: "dismissed",
    });
    expect(
      await rows(alex, "select * from tasks where space_id=$1", [space_id]),
    ).toEqual([]);
  });
  it("requires manual acceptance, stops at rejection and marks competing proposals stale", async () => {
    const { space_id } = await pair();
    const manual = {
      space_id,
      title: "Edit deck",
      kind: "new_task",
      assignee_id: sam,
      due_date: "2028-03-01",
    };
    const p = await act(alex, "propose", manual);
    expect(p).toMatchObject({
      status: "pending",
      origin: "manual",
      required_approvers: [sam],
    });
    await expect(act(alex, "approve", { id: p.id })).rejects.toThrow(
      /responsible/,
    );
    await act(sam, "reject", { id: p.id });
    expect(await act(sam, "approve", { id: p.id })).toMatchObject({
      status: "rejected",
    });
    expect(
      await rows(alex, "select * from tasks where space_id=$1", [space_id]),
    ).toEqual([]);
    const next = await act(alex, "propose", {
      ...manual,
      title: "Revise the deck",
    });
    const { approved_task_id: id } = await act(sam, "approve", { id: next.id });
    const earlier = await act(alex, "propose", update(space_id, id));
    const later = await act(sam, "propose", {
      ...update(space_id, id),
      assignee_id: alex,
    });
    await act(alex, "approve", { id: later.id });
    await act(sam, "update_task", { id, version: 1, title: "Edited by Sam" });
    for (const proposal of [earlier, later])
      expect(await act(sam, "approve", { id: proposal.id })).toMatchObject({
        status: "stale",
      });
    await expect(act(alex, "propose", update(space_id, id))).rejects.toThrow(
      /changed/,
    );
    expect(
      await rows(alex, "select * from task_history where task_id=$1", [id]),
    ).toHaveLength(2);
  });
});

describe("Access boundaries", () => {
  it("grants anonymous clients neither table reads nor actions", async () => {
    for (const sql of [
      "select * from public.messages",
      "select * from public.tasks",
      "select public.cg_action('create_space','{}')",
    ]) {
      await expect(
        pool.transaction(async (tx) => {
          await tx.query("set local role anon");
          await tx.query(sql);
        }),
      ).rejects.toThrow(/permission denied/);
    }
  });
  it("caps the latest messages by count and rejects out-of-window evidence and excess drafts", async () => {
    const { space_id } = await pair();
    const posts: Row[] = [];
    for (let index = 0; index < 53; index++) {
      posts.push(
        await act(sam, "send", message(space_id, `Commitment ${index}`)),
      );
    }
    const review = await act(alex, "begin_review", { space_id });
    expect(review.messages.map((m) => m.id)).toEqual(
      posts.slice(-50).map((m) => m.id),
    );
    const save = (index: number) =>
      act(alex, "save_draft", commitment(space_id, [posts[index].id]));
    await expect(save(0)).rejects.toThrow(/evidence/);
    for (let i = 3; i < 11; i++)
      expect(await save(i)).toMatchObject({ status: "draft" });
    await expect(save(11)).rejects.toThrow(/evidence/);
  });
  it("revokes access to proposals, message evidence and decisions on removal", async () => {
    const { space_id } = await pair();
    const msg = await act(
      sam,
      "send",
      message(space_id, "I will draft the outline"),
    );
    await act(alex, "begin_review", { space_id });
    const { id } = await act(
      alex,
      "save_draft",
      commitment(space_id, [msg.id]),
    );
    await act(alex, "submit", { id });
    await act(alex, "remove_member", { space_id, user_id: sam });
    for (const table of ["messages", "ai_suggestions"]) {
      expect(
        await rows(sam, "select * from " + table + " where space_id=$1", [
          space_id,
        ]),
      ).toHaveLength(0);
    }
    await expect(act(sam, "approve", { id })).rejects.toThrow(/access/);
    expect(
      await rows(alex, "select status from ai_suggestions where id=$1", [id]),
    ).toEqual([{ status: "stale" }]);
    expect(
      await rows(alex, "select * from tasks where space_id=$1", [space_id]),
    ).toHaveLength(0);
  });
});
