import { checkRequest, analysisSummary } from "../lib/proposals";
import { useState } from "react";
import {
  ArrowRight,
  Check,
  ChevronRight,
  History as HistoryIcon,
  MessageSquareQuote,
  Sparkles,
} from "lucide-react";
import { Drawer, ErrorLine, useBusy } from "../components/ui";
import {
  shortDate,
  timestamp,
  type Context,
  type Proposal,
  type Task,
  type History,
} from "../lib/model";
import { analyze } from "../lib/api";
const formatted = (d: string | null) =>
  d ? shortDate(d, true) : "No deadline";
export function ReviewAction({ c, id }: { c: Context; id: string }) {
  const count = c.db.ai_suggestions.filter(
    (s) => s.space_id === id && ["draft", "pending"].includes(s.status),
  ).length;
  return (
    <button
      className="text review-link"
      onClick={() => c.open({ kind: "review", space: id })}
    >
      <Sparkles />
      Review commitments{count > 0 ? " (" + count + ")" : ""}
    </button>
  );
}
export function Attention({ c }: { c: Context }) {
  const waiting = c.db.ai_suggestions.filter(
    (p) =>
      p.status === "pending" &&
      p.required_approvers.includes(c.user.id) &&
      !c.db.suggestion_approvals.some(
        (a) => a.user_id === c.user.id && a.suggestion_id === p.id,
      ),
  );
  const [more, showMore] = useState(false);
  if (!waiting.length) return null;
  return (
    <section className="card deadlines">
      <h2>
        <Sparkles size={19} />
        Needs your approval
      </h2>
      {(more ? waiting : waiting.slice(0, 3)).map((p) => (
        <button
          key={p.id}
          onClick={() =>
            c.open({ kind: "review", space: p.space_id, proposal: p.id })
          }
        >
          <span>
            <strong>{p.proposed_payload.title}</strong>
            <small>
              {c.db.spaces.find((s) => s.id === p.space_id)?.name} ·{" "}
              {p.kind === "new_task" ? "New task" : "Proposed change"}
            </small>
          </span>
          <ChevronRight />
        </button>
      ))}
      {waiting.length > 3 && (
        <button
          className="text"
          aria-expanded={more}
          onClick={() => showMore(!more)}
        >
          {more ? "Show fewer" : "Show all " + waiting.length + " requests"}
        </button>
      )}
    </section>
  );
}
export function Assignee({
  focus = false,
  c,
  id,
  value,
  change,
}: {
  c: Context;
  id: string;
  value: string;
  change: (value: string) => void;
  focus?: boolean;
}) {
  return (
    <label>
      Assignee
      <select
        autoFocus={focus}
        required
        value={value}
        onChange={(e) => change(e.target.value)}
      >
        {c.db.space_members
          .filter((m) => m.space_id === id)
          .map((m) => (
            <option key={m.user_id} value={m.user_id}>
              {c.name(m.user_id)}
              {m.user_id === c.user.id ? " (you)" : ""}
            </option>
          ))}
      </select>
    </label>
  );
}
function Evidence({ c, ids }: { c: Context; ids: string[] }) {
  // The DB normalizes citation IDs for dedupe. Display in conversation order.
  return ids
    .map((id) => ({ id, m: c.db.messages.find((x) => x.id === id) }))
    .sort((a, b) => (a.m?.position ?? Infinity) - (b.m?.position ?? Infinity))
    .map(({ id, m }) => {
      return m ? (
        <button
          key={id}
          type="button"
          className="evidence"
          onClick={() => c.visit("Chats", m.space_id, m.id)}
        >
          <span className="meta">
            {c.name(m.sender_id)} · {timestamp(m.created_at, c.tz)}
          </span>
          <span className="quote">{m.body}</span>
          <span className="jump">
            <MessageSquareQuote />
            View original message
          </span>
        </button>
      ) : (
        <small key={id}>Source unavailable. Refresh to retry.</small>
      );
    });
}
const labels = {
  draft: "Draft",
  pending: "Awaiting approval",
  approved: "Approved",
  rejected: "Rejected",
  dismissed: "Dismissed",
  stale: "Out of date",
};
export function EditNote({ c, p }: { c: Context; p?: Proposal }) {
  if (!p || p.origin === "manual" || p.kind === "clarification") return null;
  const first = p.original_payload,
    now = p.proposed_payload;
  if (!first)
    return (
      <div className="edit-note">
        {p.edited_by && <strong>Edited by {c.name(p.edited_by)}</strong>}Earlier
        proposal · Original draft unavailable. Verify the fields against the
        message.
      </div>
    );
  if (!p.edited_by) return null;
  const owner = (id: string | null) => (id ? c.name(id) : "Unassigned");
  const updates = [
    first.due_date !== now.due_date &&
      "Due date: " +
        formatted(first.due_date) +
        " → " +
        formatted(now.due_date),
    first.assignee_id !== now.assignee_id &&
      "Assignee: " + owner(first.assignee_id) + " → " + owner(now.assignee_id),
    first.title !== now.title && "Title: " + first.title + " → " + now.title,
    first.description !== now.description && "Description edited",
  ].filter(Boolean);
  return (
    <div className="edit-note">
      <strong>Edited by {c.name(p.edited_by)}</strong>
      {updates.length ? (
        <>
          <div>Changes to the original suggestion</div>
          {updates.map((line) => (
            <div key={String(line)}>{line}</div>
          ))}
        </>
      ) : (
        <div>Fields match the original suggestion again.</div>
      )}
      {first.description !== now.description && (
        <details>
          <summary>Original description</summary>
          <p>{first.description || "No description"}</p>
        </details>
      )}
    </div>
  );
}
function Item({ c, p }: { c: Context; p: Proposal }) {
  const { error, busy, run } = useBusy(),
    [editing, edit] = useState(false);
  const d = p.proposed_payload;
  const [assignee, assign] = useState(d.assignee_id || "");
  const mine = p.requested_by === c.user.id,
    draft = p.status === "draft",
    pending = p.status === "pending";
  const change = p.kind === "change_task",
    unclear = p.kind === "clarification";
  const initial = c.db.task_history.find(
    (h) =>
      h.task_id === p.target_task_id &&
      h.after_state.version === p.base_version,
  )?.after_state;
  const decisions = c.db.suggestion_approvals.filter(
    (a) => a.suggestion_id === p.id,
  );
  const waiting = p.required_approvers.filter(
    (id) => !decisions.some((a) => a.user_id === id),
  );
  const action = (op: string) =>
    run(async () => {
      await c.mutate(op, { id: p.id });
    });
  return (
    <article className="proposal card stack">
      <div>
        <div className="by">
          <span
            role="status"
            className={
              "status " +
              (p.status === "stale" || p.status === "rejected" ? "late" : "")
            }
          >
            {labels[p.status]}
          </span>
          <small>
            {p.origin === "manual" ? "Request by" : "Reviewed by"}{" "}
            {c.name(p.requested_by)}
          </small>
        </div>
        <h3>{d.title}</h3>
      </div>
      {editing && draft ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            void run(async () => {
              await c.mutate("edit_draft", {
                id: p.id,
                title: fd.get("title") || d.title,
                description: fd.get("description") ?? d.description,
                assignee_id: assignee,
                due_date: fd.get("due_date") || null,
              });
              edit(false);
            });
          }}
        >
          {!change && (
            <>
              <label>
                Title
                <input
                  name="title"
                  autoFocus
                  maxLength={160}
                  required
                  defaultValue={d.title}
                />
              </label>
              <label>
                Description
                <textarea
                  name="description"
                  maxLength={2000}
                  defaultValue={d.description}
                />
              </label>
            </>
          )}
          <Assignee
            focus={change}
            c={c}
            id={p.space_id}
            value={assignee}
            change={assign}
          />
          <label>
            Due date
            <input
              name="due_date"
              type="date"
              min="0001-01-01"
              max="9999-12-31"
              defaultValue={d.due_date || ""}
            />
          </label>
          <div className="actions">
            <button disabled={busy} className="primary">
              Save draft
            </button>
            <button
              type="button"
              onClick={() => {
                edit(false);
                assign(d.assignee_id || "");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          {!unclear && (
            <div className="delta">
              <small>Assignee</small>
              <div>
                {change && initial && initial.assignee_id !== d.assignee_id && (
                  <>
                    <span className="sr-only">From </span>
                    {c.name(initial.assignee_id)}{" "}
                    <ArrowRight aria-hidden="true" />
                    <span className="sr-only"> to </span>
                  </>
                )}
                {d.assignee_id ? c.name(d.assignee_id) : "Unassigned"}
              </div>
              <small>Due date</small>
              <div>
                {change && initial && initial.due_date !== d.due_date && (
                  <>
                    <span className="sr-only">From </span>
                    {formatted(initial.due_date)}{" "}
                    <ArrowRight aria-hidden="true" />
                    <span className="sr-only"> to </span>
                  </>
                )}
                {formatted(d.due_date)}
              </div>
              {d.description && <p>{d.description}</p>}
            </div>
          )}
          {p.after_dismissal && (
            <p>
              A later message adds evidence after a previous dismissal. Check
              the new source before confirming.
            </p>
          )}
          <EditNote c={c} p={p} />
          {p.origin === "message" &&
            (unclear || (p.original_payload && !p.edited_by)) &&
            (d.ambiguity || d.rationale) && <p>{d.ambiguity || d.rationale}</p>}
          {!!p.evidence_message_ids.length && <h4>Original conversation</h4>}
          <Evidence c={c} ids={p.evidence_message_ids} />
          {p.status === "stale" && (
            <p>
              The plan or membership changed. Review the latest messages again.
            </p>
          )}
          {unclear && draft && (
            <p>
              Clarify this in chat, then review again. No task will be created
              from this item.
            </p>
          )}
          {pending && (
            <small>
              Waiting for {waiting.map(c.name).join(" and ")}. The plan stays
              unchanged until everyone required agrees.
            </small>
          )}
          {decisions.map((a) => (
            <small key={a.user_id}>
              {c.name(a.user_id)}{" "}
              {a.decision === "approve" ? "approved" : "rejected"}
            </small>
          ))}
          {p.status === "approved" && <small>Saved to the shared plan.</small>}
          <div className="actions">
            {mine && draft && !unclear && (
              <>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => action("submit")}
                >
                  Request confirmation
                </button>
                <button
                  disabled={busy}
                  onClick={() => {
                    assign(d.assignee_id || "");
                    edit(true);
                  }}
                >
                  Edit
                </button>
              </>
            )}
            {pending && waiting.includes(c.user.id) && (
              <>
                <button
                  disabled={busy}
                  className="primary"
                  onClick={() => action("approve")}
                >
                  <Check />
                  Approve
                </button>
                <button
                  disabled={busy}
                  className="danger"
                  onClick={() => action("reject")}
                >
                  Reject
                </button>
              </>
            )}
            {mine && (pending || draft) && (
              <button
                className="quiet"
                disabled={busy}
                onClick={() => action("dismiss")}
              >
                Dismiss
              </button>
            )}
          </div>
        </>
      )}
      <ErrorLine error={error} />
    </article>
  );
}
export function Review({
  c,
  id,
  proposal,
}: {
  c: Context;
  id: string;
  proposal?: string;
}) {
  const { busy, error, run } = useBusy(),
    [result, setResult] = useState("");
  const proposals = c.db.ai_suggestions
    .filter((p) => p.space_id === id)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const active = proposals.filter(
    (p) => p.status === "draft" || p.status === "pending",
  );
  const selected = proposals.find((p) => p.id === proposal);
  const closed = proposals.filter(
    (p) => p !== selected && p.status !== "pending" && p.status !== "draft",
  );
  const sections = {
    new_task: "New commitments",
    change_task: "Proposed changes",
    clarification: "Needs clarification",
  };
  const hasMessages = c.db.messages.some((m) => m.space_id === id);
  return (
    <Drawer title="Review commitments" close={() => c.open(null)}>
      <div className="review stack">
        {selected && (
          <section className="stack">
            <h2>
              {selected.kind === "change_task"
                ? "Proposed change"
                : "New commitment"}
            </h2>
            <Item key={selected.id} p={selected} c={c} />
          </section>
        )}
        <section className="consent">
          <h3>
            <Sparkles size={18} />
            Living Plans
          </h3>
          <p>
            The AI provider receives up to 50 recent messages (12,000
            characters), 50 open tasks, member names and IDs from this space,
            and your time zone. Everyone here can review suggestions. Assignees
            decide.
          </p>
          {hasMessages ? (
            <button
              disabled={busy}
              className={active.length ? "outline" : "primary"}
              onClick={() =>
                run(async () => {
                  setResult("");
                  const r = await analyze(id);
                  await c.refresh();
                  setResult(analysisSummary(r));
                })
              }
            >
              {busy
                ? "Analyzing messages…"
                : error
                  ? "Retry analysis"
                  : "Analyze recent messages"}
            </button>
          ) : (
            <p>Send a message in this space to begin.</p>
          )}
          <ErrorLine error={error} />
          {result && <p role="status">{result}</p>}
        </section>
        {Object.entries(sections).map(([kind, label]) => {
          const items = active.filter((p) => p.kind === kind && p !== selected);
          return (
            !!items.length && (
              <section className="stack" key={kind}>
                <h2>{label}</h2>
                {items.map((p) => (
                  <Item key={p.id} p={p} c={c} />
                ))}
              </section>
            )
          );
        })}
        {!!closed.length && (
          <section className="stack">
            <h2>Review history</h2>
            {closed.map((p) => (
              <Item key={p.id} p={p} c={c} />
            ))}
          </section>
        )}
      </div>
    </Drawer>
  );
}
function changes(h: History, c: Context) {
  const b = h.before_state,
    a = h.after_state;
  if (!b)
    return [
      "Created · " + c.name(a.assignee_id) + " · " + formatted(a.due_date),
    ];
  const notes = [];
  if (a.archived_at && !b.archived_at) notes.push("Archived");
  if (b.title !== a.title) notes.push(b.title + " → " + a.title);
  if (b.description !== a.description) notes.push("Description changed");
  if (b.due_date !== a.due_date)
    notes.push(formatted(b.due_date) + " → " + formatted(a.due_date));
  if (b.assignee_id !== a.assignee_id)
    notes.push(c.name(b.assignee_id) + " → " + c.name(a.assignee_id));
  if (b.status !== a.status)
    notes.push(a.status === "completed" ? "Completed" : "Reopened");
  if (b.priority !== a.priority)
    notes.push("Priority " + b.priority + " → " + a.priority);
  const steps = (x: typeof a) =>
    JSON.stringify(x.subtasks?.map((s) => [s.title, s.completed]));
  if (steps(b) !== steps(a)) notes.push("Subtasks updated");
  return notes.length ? notes : ["Saved without changes"];
}
export function Timeline({ c, task }: { c: Context; task: Task }) {
  const history = c.db.task_history
    .filter((h) => h.task_id === task.id)
    .sort((a, b) => b.after_state.version - a.after_state.version);
  return (
    <section className="history">
      <h3>
        <HistoryIcon size={18} />
        Revision history
      </h3>
      {history.map((h) => (
        <article key={h.id}>
          <small>
            v{h.after_state.version} · {c.name(h.actor_id)} ·{" "}
            {timestamp(h.changed_at, c.tz)}
          </small>
          {changes(h, c).map((s) => (
            <div key={s}>{s}</div>
          ))}
          {h.suggestion_id && (
            <small>
              Confirmed by{" "}
              {c.db.suggestion_approvals
                .filter(
                  (a) =>
                    a.suggestion_id === h.suggestion_id &&
                    a.decision === "approve",
                )
                .map((a) => c.name(a.user_id))
                .join(" and ")}
            </small>
          )}
          <EditNote
            c={c}
            p={c.db.ai_suggestions.find((p) => p.id === h.suggestion_id)}
          />
          <Evidence c={c} ids={h.evidence_message_ids} />
        </article>
      ))}
    </section>
  );
}
export function ProposeChange({ c, t }: { c: Context; t: Task }) {
  const [editing, show] = useState(false),
    [assignee, assign] = useState(t.assignee_id);
  const [date, set] = useState(t.due_date || "");
  const { busy, error, run, setError } = useBusy();
  if (!editing)
    return (
      <button className="text mt-3" onClick={() => show(true)}>
        Propose a deadline or assignee change
      </button>
    );
  return (
    <form
      className="stack confirm"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || (assignee === t.assignee_id && date === (t.due_date || "")))
          return;
        void run(async () => {
          const request = await c.mutate("propose", {
            kind: "change_task",
            space_id: t.space_id,
            title: t.title,
            description: t.description,
            target_task_id: t.id,
            base_version: t.version,
            due_date: date || null,
            assignee_id: assignee,
          });
          checkRequest(request);
          c.open({
            kind: "review",
            space: t.space_id!,
            proposal: request.id,
          });
        });
      }}
    >
      <h3>Propose a change</h3>
      <Assignee focus c={c} id={t.space_id!} value={assignee} change={assign} />
      <label>
        Proposed due date
        <input
          type="date"
          min="0001-01-01"
          max="9999-12-31"
          value={date}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <small>The current assignee and any new assignee must agree first.</small>
      <ErrorLine error={error} />
      <button
        className="primary"
        disabled={
          busy || (assignee === t.assignee_id && date === (t.due_date || ""))
        }
        type="submit"
      >
        Request confirmation
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setError("");
          assign(t.assignee_id);
          set(t.due_date || "");
          show(false);
        }}
      >
        Cancel
      </button>
    </form>
  );
}
