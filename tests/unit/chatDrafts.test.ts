import { expect, it, vi } from "vitest";
import { ChatDrafts } from "../../src/lib/chatDrafts";
import type { Mutation } from "../../src/lib/model";

it("retains independent unsent text across thread subscriptions and workspace refreshes", () => {
  const drafts = new ChatDrafts();
  const repaint = vi.fn();
  const stop = drafts.subscribe(repaint);
  drafts.edit("studio", "  A draft\nwith two lines  ");
  stop();
  drafts.edit("book", "Another draft");
  drafts.retain([{ id: "book" }, { id: "studio" }]);
  expect(repaint).toHaveBeenCalledOnce();
  expect(drafts.get("studio").body).toBe("  A draft\nwith two lines  ");
  expect(drafts.get("book").body).toBe("Another draft");
  expect(new ChatDrafts().get("studio").body).toBe("");
  drafts.retain([{ id: "book" }]);
  expect(drafts.get("studio").body).toBe("");
  expect(drafts.get("book").body).toBe("Another draft");
  drafts.retain([]);
  expect(drafts.get("book").body).toBe("");
});

it("retries exactly the same send after navigation and clears only the delivered draft", async () => {
  const drafts = new ChatDrafts();
  const send = vi
    .fn<Mutation>()
    .mockRejectedValueOnce(new Error("lost reply"))
    .mockResolvedValue({});
  drafts.edit("studio", "  One message ");
  expect(await drafts.send("studio", send)).toBe(false);
  drafts.edit("book", "Different thread");
  drafts.retain([{ id: "book" }, { id: "studio" }]);
  expect(drafts.get("studio").error).toMatch(/delivery/);
  expect(drafts.get("studio").body).toBe("  One message ");
  expect(await drafts.send("studio", send)).toBe(true);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  expect(send.mock.calls[1]).toEqual([
    "send",
    {
      body: "One message",
      space_id: "studio",
      client_message_id: expect.any(String),
    },
  ]);
  expect(drafts.get("studio")).toEqual({ busy: false, body: "", error: "" });
  expect(drafts.get("book").body).toBe("Different thread");
});

it("discards a failed attempt's identity on edit and never sends empty messages", async () => {
  const drafts = new ChatDrafts();
  const send = vi.fn<Mutation>().mockRejectedValue(new Error("failed"));
  drafts.edit("a", " \n");
  await drafts.send("a", send);
  expect(send).not.toHaveBeenCalled();
  drafts.edit("a", "A");
  await drafts.send("a", send);
  const original = drafts.get("a").retryId;
  expect(original).toBeTruthy();
  drafts.edit("a", "B");
  expect(drafts.get("a").error).toBe("");
  await drafts.send("a", send);
  expect(drafts.get("a").retryId).not.toBe(original);
});

it.each([true, false])(
  "ignores late send results after revoked access (success=%s)",
  async (success) => {
    const drafts = new ChatDrafts();
    let settle!: (v: object) => void;
    let fail!: (e: Error) => void;
    const send = vi.fn<Mutation>(
      () =>
        new Promise((resolve, reject) => {
          settle = resolve;
          fail = reject;
        }),
    );
    drafts.edit("a", "Old membership");
    const result = drafts.send("a", send);
    expect(await drafts.send("a", send)).toBe(false);
    expect(send).toHaveBeenCalledOnce();
    drafts.retain([]);
    drafts.retain([{ id: "a" }]);
    drafts.edit("a", "New membership");
    if (success) settle({});
    else fail(new Error("delivery unknown"));
    expect(await result).toBe(false);
    expect(drafts.get("a")).toEqual({
      busy: false,
      body: "New membership",
      error: "",
    });
  },
);
