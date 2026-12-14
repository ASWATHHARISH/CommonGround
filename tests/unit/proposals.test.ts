import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { EditNote, Review, Timeline } from "../../src/features/LivingPlans";
import type { Context, Proposal, Task } from "../../src/lib/model";
import { analysisSummary, checkRequest } from "../../src/lib/proposals";

const initial = {
  title: "Prepare demo",
  description: "",
  assignee_id: "a",
  due_date: "2026-12-18",
  changed_fields: [],
  rationale: "Promised a demo by December 18.",
};
const p: Proposal = {
  target_task_id: null,
  base_version: null,
  approved_task_id: null,
  after_dismissal: false,
  created_at: "2026-12-14T00:00:00Z",
  updated_at: "2026-12-14T01:00:00Z",
  id: "item",
  kind: "new_task",
  status: "draft",
  space_id: "studio",
  origin: "message",
  edited_by: "a",
  original_payload: initial,
  proposed_payload: { ...initial, due_date: "2026-12-21" },
  requested_by: "a",
  required_approvers: ["a"],
  evidence_message_ids: ["message"],
};
const c = {
  tz: "UTC",
  user: { id: "a" },
  name: (id: string) => (id === "a" ? "Alex" : "Sam"),
  db: {
    messages: [
      {
        id: "message",
        space_id: "studio",
        sender_id: "a",
        body: "I’ll prepare the demo by 2026-12-18.",
        created_at: "2026-12-14T01:22:33Z",
      },
    ],
    ai_suggestions: [p],
    suggestion_approvals: [],
    task_history: [],
  },
} as unknown as Context;
const card = (props: Partial<Proposal>) =>
  renderToStaticMarkup(
    createElement(Review, {
      c: { ...c, db: { ...c.db, ai_suggestions: [{ ...p, ...props }] } },
      id: "studio",
    }),
  );
it("separates human edits from the original quote and suppresses the previous explanation in all states", () => {
  for (const status of ["draft", "pending", "approved", "dismissed"] as const) {
    const html = card({ status });
    expect(html).toContain("Edited by Alex");
    expect(html).toMatch(/Dec 18[^<]*→[^<]*Dec 21/);
    expect(html).toContain("Original conversation");
    expect(html).toContain("I’ll prepare the demo by 2026-12-18.");
    expect(html).not.toContain(initial.rationale);
  }
});
it("shows an unedited explanation only when original values were retained", () => {
  expect(card({ edited_by: null, proposed_payload: initial })).toContain(
    initial.rationale,
  );
  const legacy = card({ original_payload: null, edited_by: null });
  expect(legacy).not.toContain(initial.rationale);
  expect(legacy).toContain("Original draft unavailable");
  expect(card({ after_dismissal: true })).toContain("later message");
});
it("keeps attribution and dates in the approved task's audit trail", () => {
  const task = {
    id: "t",
    version: 1,
    assignee_id: "a",
    due_date: "2026-12-21",
  } as Task;
  const html = renderToStaticMarkup(
    createElement(Timeline, {
      task,
      c: {
        ...c,
        db: {
          ...c.db,
          task_history: [
            {
              task_id: "t",
              id: "h",
              actor_id: "a",
              suggestion_id: "item",
              before_state: null,
              after_state: task,
              evidence_message_ids: ["message"],
              changed_at: "2026-12-15T00:00:00Z",
            },
          ],
        },
      },
    }),
  );
  expect(html).toContain("Edited by Alex");
  expect(html).toMatch(/Dec 18[^<]*→[^<]*Dec 21/);
  expect(html).toContain("I’ll prepare the demo by 2026-12-18.");
});
it("distinguishes cleared dates, changed owners and changed titles", () => {
  const html = renderToStaticMarkup(
    createElement(EditNote, {
      c,
      p: {
        ...p,
        proposed_payload: {
          ...initial,
          title: "Launch",
          assignee_id: "s",
          due_date: null,
        },
      },
    }),
  );
  expect(html).toContain("→ No deadline");
  expect(html).toContain("Alex → Sam");
  expect(html).toContain("Prepare demo → Launch");
});
it("announces a suppressed dismissal without creating another pending request", () => {
  expect(
    analysisSummary({ saved: 0, duplicates: 1, dismissed: 1, skipped: 0 }),
  ).toContain("1 previously dismissed");
  for (const status of [
    "dismissed",
    "pending",
    "rejected",
    "approved",
    "stale",
  ])
    expect(() => checkRequest({ duplicate: true, status })).toThrow(
      "No new request was sent",
    );
  expect(() => checkRequest({ id: "new", status: "pending" })).not.toThrow();
});
it("displays several cited messages in chat order, never in fingerprint order", () => {
  const newest = {
    ...c.db.messages[0],
    id: "a-new",
    body: "Later quote",
    position: 2,
  };
  const oldest = { ...newest, id: "z-old", body: "Earlier quote", position: 1 };
  const html = renderToStaticMarkup(
    createElement(Review, {
      id: "studio",
      c: {
        ...c,
        db: {
          ...c.db,
          messages: [newest, oldest],
          ai_suggestions: [
            { ...p, evidence_message_ids: [newest.id, oldest.id] },
          ],
        },
      },
    }),
  );
  expect(html).toContain("Earlier quote");
  expect(html.indexOf("Earlier quote")).toBeLessThan(
    html.indexOf("Later quote"),
  );
});
it("keeps the selected decision visible exactly once when it closes", () => {
  const html = renderToStaticMarkup(
    createElement(Review, {
      id: "studio",
      proposal: p.id,
      c: {
        ...c,
        db: { ...c.db, ai_suggestions: [{ ...p, status: "approved" }] },
      },
    }),
  );
  expect(html.match(/Saved to the shared plan/g)).toHaveLength(1);
  expect(html.indexOf("Saved to the shared plan")).toBeLessThan(
    html.indexOf("Analyze recent messages"),
  );
});
