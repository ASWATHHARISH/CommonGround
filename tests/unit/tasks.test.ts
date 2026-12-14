import { expect, it } from "vitest";
import { lists, calendar, shortDate, type Data } from "../../src/lib/model";
it("makes a local calendar date without shifting date-only strings", () => {
  const near = new Date("2026-12-14T18:31:00Z");
  expect(calendar("Asia/Kolkata", near)).toBe("2026-12-15");
  expect(calendar("America/New_York", near)).toBe("2026-12-14");
  expect(shortDate("2026-12-15")).toMatch(/^Dec 15/);
});
it("groups only my open work, excludes archived tasks and counts local completions", () => {
  const db = {
    tasks: [
      "2026-12-13",
      "2026-12-14",
      null,
      "2026-12-20",
      "2026-12-18",
      "2026-12-14",
      null,
      null,
    ].map((due_date, i) => ({
      due_date,
      created_at: "2026-12-13",
      assignee_id: i === 5 ? "other" : "me",
      status: i === 6 ? "completed" : "open",
      completed_at: i === 6 ? "2026-12-13T22:00:00Z" : null,
      archived_at: i === 7 ? "2026-12-13" : null,
    })),
  } as Data;
  const result = lists(db, "me", "2026-12-14", "Asia/Kolkata");
  expect(result.tasks.length).toBe(6);
  expect(result.open.length).toBe(5);
  expect(result.overdue.length).toBe(1);
  expect(result.done.length).toBe(1);
  expect(result.due.length).toBe(1);
  expect(result.upcoming.map((t) => t.due_date)).toEqual([
    "2026-12-18",
    "2026-12-20",
  ]);
});
