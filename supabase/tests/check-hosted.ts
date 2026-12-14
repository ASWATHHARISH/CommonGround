// Opt-in acceptance check for a disposable Supabase project. Never imported by
// the app or Vitest. See README.md here for side effects and configuration.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

type Actor = { id: string; client: SupabaseClient };
type Input = Record<string, unknown>;
type Result = {
  id: string;
  token: string;
  space_id: string;
  status: string;
  approved_task_id: string;
  version: number;
  assignee_id: string;
  messages: { id: string }[];
  tasks: { id: string }[];
};
class CheckFailure extends Error {}
const names = ["ALEX", "SAM", "MIRA"] as const;
function required(name: string) {
  const value = process.env[name];
  if (!value?.trim()) throw new CheckFailure("Missing " + name);
  return value;
}
function check(condition: unknown, label: string): asserts condition {
  if (!condition) throw new CheckFailure(label);
}
const sessions: SupabaseClient[] = [];
async function login() {
  const endpoint = new URL(required("CG_HOSTED_URL"));
  check(
    endpoint.protocol === "https:" &&
      !endpoint.username &&
      !endpoint.password &&
      endpoint.href === endpoint.origin + "/",
    "Expected an HTTPS Supabase project origin",
  );
  const key = required("CG_HOSTED_PUBLISHABLE_KEY");
  check(key.startsWith("sb_publishable_"), "Use a Supabase publishable key");
  const accounts = names.map((name) => ({
    email: required("CG_" + name + "_EMAIL"),
    password: required("CG_" + name + "_PASSWORD"),
  }));
  check(
    new Set(accounts.map((account) => account.email.trim().toLowerCase()))
      .size === 3,
    "Expected three separate accounts",
  );
  const actors: Actor[] = [];
  for (const [index, account] of accounts.entries()) {
    const client = createClient(endpoint.origin, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    const { data, error } = await client.auth.signInWithPassword(account);
    check(
      !error && data.user && data.session,
      "Sign-in failed for " + names[index],
    );
    sessions.push(client);
    const { data: verified, error: verifyError } = await client.auth.getUser();
    check(
      !verifyError &&
        verified.user?.id === data.user.id &&
        verified.user.role === "authenticated",
      "Authenticated user verification failed",
    );
    actors.push({ id: data.user.id, client });
  }
  check(
    new Set(actors.map((actor) => actor.id)).size === 3,
    "Three distinct JWT identities required",
  );
  return actors;
}
function rpc(user: Actor, action: string, data: Input) {
  return user.client.rpc("cg_action", { action, data });
}
async function act(user: Actor, action: string, data: Input) {
  const response = await rpc(user, action, data);
  check(!response.error && response.data, "Action failed: " + action);
  return response.data as Result;
}
async function denied(
  attempt: PromiseLike<{ error: { code: string } | null }>,
  label: string,
) {
  const { error } = await attempt;
  // Transport, malformed-input and missing-migration errors must never count as denials.
  check(
    error && ["P0001", "42501"].includes(error.code),
    "Expected access denial for " + label,
  );
}
async function read(user: Actor, table: string, key: string, id: string) {
  const { data, error } = await user.client.from(table).select("*").eq(key, id);
  check(!error && Array.isArray(data), "Read failed for " + table);
  return data as Input[];
}
async function hidden(user: Actor, table: string, key: string, id: string) {
  check(
    (await read(user, table, key, id)).length === 0,
    "Unexpectedly visible " + table,
  );
}

async function run() {
  const [alex, sam, mira] = await login();
  const label = "Fictional acceptance " + randomUUID();
  const personal = await act(alex, "create_task", {
    title: "Private review",
    subtasks: [{ title: "Read draft" }],
  });
  try {
    const { id: space_id } = await act(alex, "create_space", { name: label });
    const { token } = await act(alex, "invite", { space_id });
    check(
      (await act(sam, "join", { token })).space_id === space_id,
      "Join returned wrong space",
    );
    await denied(rpc(mira, "join", { token }), "invite replay");
    await denied(
      mira.client
        .from("space_members")
        .insert({ user_id: mira.id, space_id, role: "owner" }),
      "self membership",
    );
    await denied(
      alex.client.from("space_invites").select("id").eq("space_id", space_id),
      "invite listing",
    );
    await hidden(mira, "spaces", "id", space_id);
    await hidden(mira, "space_members", "space_id", space_id);
    await hidden(sam, "settings", "id", alex.id);
    for (const actor of [sam, mira]) {
      await hidden(actor, "tasks", "id", personal.id);
      await hidden(actor, "subtasks", "task_id", personal.id);
      await hidden(actor, "task_history", "task_id", personal.id);
      await denied(
        rpc(actor, "update_task", {
          id: personal.id,
          version: 1,
          title: "Unwanted change",
        }),
        "private edit",
      );
    }
    console.log(
      "PASS • signed-in accounts, membership and private task isolation",
    );
    const due_date = new Date(Date.now() + 3 * 86400000)
      .toISOString()
      .slice(0, 10);
    const post = {
      space_id,
      client_message_id: randomUUID(),
      body: "I'll prepare the outline by " + due_date,
    };
    const [sent, retried] = await Promise.all([
      act(sam, "send", post),
      act(sam, "send", post),
    ]);
    check(
      sent.id === retried.id &&
        (await read(alex, "messages", "space_id", space_id)).length === 1,
      "Message retry created duplicates",
    );
    const resource = await act(alex, "resource", {
      title: "Reference",
      url: "https://example.org/",
      space_id,
    });
    check(
      (await read(sam, "resources", "id", resource.id)).length === 1,
      "Missing shared link",
    );
    await hidden(mira, "messages", "space_id", space_id);
    await hidden(mira, "resources", "id", resource.id);
    await denied(rpc(mira, "send", post), "outsider message");
    await denied(rpc(mira, "begin_review", { space_id }), "outsider review");
    const context = await act(alex, "begin_review", { space_id });
    check(
      context.tasks.length === 0 &&
        context.messages.length === 1 &&
        context.messages[0].id === sent.id,
      "Review context escaped its space",
    );
    // Fixture, not a model run. Exercise the same authenticated draft RPC.
    const draft = {
      space_id,
      kind: "new_task",
      title: "Prepare the outline",
      description: null,
      assignee_id: sam.id,
      due_date,
      changed_fields: [],
      target_task_id: null,
      base_version: null,
      evidence_message_ids: [sent.id],
      rationale: "Sam accepted the outline.",
      ambiguity: null,
    };
    await denied(
      rpc(alex, "save_draft", {
        ...draft,
        evidence_message_ids: [randomUUID()],
      }),
      "unknown evidence",
    );
    const { id } = await act(alex, "save_draft", draft);
    await denied(rpc(sam, "approve", { id }), "unsubmitted approval");
    await act(alex, "submit", { id });
    await hidden(mira, "ai_suggestions", "id", id);
    await denied(rpc(mira, "approve", { id }), "outsider approval");
    await denied(rpc(alex, "approve", { id }), "owner override");
    await denied(
      alex.client
        .from("suggestion_approvals")
        .insert({ suggestion_id: id, user_id: sam.id, decision: "approve" }),
      "forged approval",
    );
    await hidden(alex, "tasks", "space_id", space_id);
    const [first, second] = await Promise.all([
      act(sam, "approve", { id }),
      act(sam, "approve", { id }),
    ]);
    check(
      first.status === "approved" &&
        second.approved_task_id === first.approved_task_id,
      "Approval race returned different tasks",
    );
    const target = first.approved_task_id;
    const task = async () => (await read(alex, "tasks", "id", target))[0];
    const history = () => read(alex, "task_history", "task_id", target);
    check(
      (await read(alex, "tasks", "space_id", space_id)).length === 1 &&
        (await history()).length === 1,
      "Duplicate task or audit entry",
    );
    check(
      (await task()).due_date === due_date &&
        (await task()).assignee_id === sam.id,
      "Applied unexpected fields",
    );
    await denied(
      sam.client.from("task_history").delete().eq("task_id", target),
      "history deletion",
    );
    await denied(
      alex.client
        .from("tasks")
        .update({ assignee_id: alex.id })
        .eq("id", target),
      "direct task edit",
    );
    await hidden(mira, "tasks", "id", target);
    await hidden(mira, "task_history", "task_id", target);
    await hidden(mira, "suggestion_approvals", "suggestion_id", id);
    console.log(
      "PASS • deduplicated messages, bounded context, evidence and concurrent approval requests",
    );
    const transfer = {
      space_id,
      kind: "change_task",
      target_task_id: target,
      base_version: 1,
      assignee_id: alex.id,
    };
    const stale = await act(alex, "propose", transfer);
    await act(alex, "approve", { id: stale.id });
    check(
      (await task()).assignee_id === sam.id,
      "Reassignment without both approvals",
    );
    await act(sam, "update_task", {
      id: target,
      version: 1,
      title: "Revised outline",
    });
    check(
      (await act(sam, "approve", { id: stale.id })).status === "stale",
      "Stale approval applied",
    );
    const next = await act(alex, "propose", { ...transfer, base_version: 2 });
    await Promise.all([
      act(alex, "approve", { id: next.id }),
      act(sam, "approve", { id: next.id }),
    ]);
    const final = await task();
    check(
      final.assignee_id === alex.id &&
        final.version === 3 &&
        final.due_date === due_date &&
        (await history()).length === 3,
      "Transfer failed atomicity or changed deadline",
    );
    await act(alex, "remove_member", { space_id, user_id: sam.id });
    await hidden(sam, "messages", "space_id", space_id);
    await hidden(sam, "tasks", "id", target);
    await hidden(sam, "task_history", "task_id", target);
    await hidden(sam, "ai_suggestions", "space_id", space_id);
    await act(alex, "delete_task", { id: target, version: 3 });
    console.log(
      "PASS • stale protection, concurrent dual consent and immediate revocation",
    );
  } finally {
    await act(alex, "delete_task", { id: personal.id, version: 1 });
  }
}

// Report only fixed test labels. Never print SDK responses, tokens or account data.
try {
  await run();
} catch (error) {
  const detail =
    error instanceof CheckFailure
      ? error.message
      : "Check isolated project setup and connectivity.";
  console.error("Hosted check failed • " + detail);
  process.exitCode = 1;
} finally {
  await Promise.allSettled(
    sessions.map((client) => client.auth.signOut({ scope: "local" })),
  );
}
