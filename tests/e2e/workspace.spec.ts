import { randomUUID } from "node:crypto";
import {
  test as base,
  expect,
  type Page,
  type Locator,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import type { Data } from "../../src/lib/model";

const phone = { width: 390, height: 844 };
const group = "Research circle";
const test = base.extend<{ peers: { sam: Page; mira: Page } }>({
  peers: async ({ browser, baseURL }, provide) => {
    const settings = { baseURL, locale: "en-US", timezoneId: "Asia/Kolkata" };
    const sam = await browser.newContext({
      ...settings,
      viewport: phone,
      isMobile: true,
      hasTouch: true,
    });
    const mira = await browser.newContext({
      ...settings,
      viewport: { width: 1440, height: 900 },
    });
    try {
      await provide({ sam: await sam.newPage(), mira: await mira.newPage() });
    } finally {
      await Promise.all([sam.close(), mira.close()]);
    }
  },
});
const button = (root: Page | Locator, name: string | RegExp) =>
  root.getByRole("button", { name, exact: typeof name === "string" });
const modal = (page: Page, name?: string) =>
  page.getByRole("dialog", { name, exact: true });
const nav = (page: Page) => page.getByRole("navigation", { name: "Primary" });
const go = (page: Page, name: "Today" | "Chats" | "Spaces") =>
  button(nav(page), name).click();
const close = async (page: Page) => {
  await button(modal(page), "Close").click();
  await expect(modal(page)).toHaveCount(0);
};

function monitor(...pages: Page[]) {
  const errors: string[] = [];
  for (const page of pages) {
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (entry) => {
      if (entry.type() !== "error") return;
      // Negative paths assert these specific failed HTTP responses in the UI.
      if (
        /^Failed to load resource:.*(?:status of (?:400|503)\b|net::ERR_FAILED)/i.test(
          entry.text(),
        )
      )
        return;
      errors.push(entry.text());
    });
  }
  return () => expect(errors).toEqual([]);
}

async function fits(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.documentElement;
        const dialog = document.querySelector("dialog[open]");
        return Math.max(
          root.scrollWidth - root.clientWidth,
          dialog ? dialog.scrollWidth - dialog.clientWidth : 0,
        );
      }),
    )
    .toBeLessThanOrEqual(1);
}
async function accessible(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    violations.map((v) => ({
      rule: v.id,
      help: v.help,
      targets: v.nodes.map((n) => n.target),
    })),
  ).toEqual([]);
}
async function snapshot(page: Page): Promise<Data> {
  // The context request client shares only this browser user's session.
  const response = await page.request.get(
    new URL("/api/data", page.url()).href,
  );
  expect(response.status()).toBe(200);
  return response.json();
}
async function signup(page: Page, name: string, invite?: string) {
  const email = name.toLowerCase() + "-" + randomUUID() + "@example.test";
  const password = randomUUID();
  await page.goto(invite || "/");
  await button(page, "Create an account").click();
  await page.getByLabel("Display name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel(/^Password/).fill(password);
  await button(page, "Create account").click();
  if (invite) {
    await expect(modal(page, "Join space")).toBeVisible();
    expect(new URL(page.url()).hash).toBe("");
  } else {
    await expect(nav(page).getByRole("button")).toHaveText([
      "Today",
      "Chats",
      "Spaces",
    ]);
  }
  return { email, password };
}
async function createSpace(page: Page) {
  await go(page, "Spaces");
  await button(page, "New space").click();
  await modal(page).getByLabel("Space name").fill(group);
  await button(modal(page), "Create space").click();
  await expect(page.getByRole("heading", { name: group })).toBeVisible();
}
async function inviteMember(alex: Page, sam: Page) {
  await button(alex, /^Invite/).click();
  const members = modal(alex, "Members");
  await button(members, "Create invite link").click();
  const input = members.getByLabel("One-use invitation");
  await expect(input).toHaveValue(/#invite=[0-9a-f]{64}$/);
  const link = await input.inputValue();
  expect(new URL(link).origin).toBe(new URL(alex.url()).origin);
  await close(alex);
  await signup(sam, "Sam", link);
  await expect(modal(sam).getByLabel("Invitation link or code")).toHaveValue(
    link.split("#invite=")[1],
  );
  expect((await snapshot(sam)).spaces).toHaveLength(0);
  await button(modal(sam), "Join space").click();
  await expect(sam.getByRole("heading", { name: group })).toBeVisible();
  await expect(button(alex, /^Invite.*2 members/)).toBeVisible();
  return link;
}

test("private tasks survive refresh and sign-in, including steps, filters, reopening and deletion", async ({
  page,
}) => {
  const clean = monitor(page);
  const account = await signup(page, "Alex");
  const add = button(page, "Add task");
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(modal(page, "Add task").getByLabel("Task title")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();

  await add.click();
  const drawer = modal(page);
  const title = drawer.getByLabel("Task title");
  await title.fill("Read research notes");
  await title.press("Enter");
  await button(page, /Read research notes/).click();
  await title.fill("Revise research notes");
  await drawer.getByLabel("Priority").selectOption("high");
  await button(drawer, "Add subtask").click();
  await drawer
    .getByLabel("Subtask 1", { exact: true })
    .fill("Review citations");
  await drawer.getByLabel("Complete subtask 1").check();
  const day = await drawer.getByLabel("Due date").inputValue();
  const future = new Date(day + "T12:00:00Z");
  future.setUTCDate(future.getUTCDate() + 3);
  await drawer.getByLabel("Due date").fill(future.toISOString().slice(0, 10));
  await button(drawer, "Save changes").click();
  await expect(drawer).toHaveCount(0);
  await page.reload();
  await button(page, /^Upcoming/).click();
  await button(page, /Revise research notes/).click();
  await expect(drawer.getByLabel("Priority")).toHaveValue("high");
  await expect(drawer.getByLabel("Complete subtask 1")).toBeChecked();
  await expect(drawer.getByLabel("Subtask 1", { exact: true })).toHaveValue(
    "Review citations",
  );
  await drawer.getByLabel("Due date").fill("");
  await button(drawer, "Save changes").click();
  await expect(
    page.getByRole("heading", { name: "No upcoming deadlines" }),
  ).toBeVisible();
  await button(page, /^All\s*\d/).click();
  await button(page, /Revise research notes/).click();
  await expect(drawer.getByLabel("Due date")).toHaveValue("");
  await drawer.getByLabel("Due date").fill(day);
  await button(drawer, "Save changes").click();
  await expect(drawer).toHaveCount(0);
  await button(page, /^Profile and settings/).click();
  await button(drawer, "Sign out").click();
  await page.getByLabel("Email").fill(account.email);
  await page.getByLabel(/^Password/).fill(account.password);
  await button(page, "Sign in").click();
  const checkbox = page.getByRole("checkbox", {
    name: "Complete Revise research notes",
  });
  await checkbox.click();
  await expect(drawer).toHaveCount(0);
  await button(page, /^Completed today/).click();
  await page
    .getByRole("checkbox", { name: "Reopen Revise research notes" })
    .click();
  await expect(checkbox).toBeVisible();
  await button(page, /Revise research notes/).click();
  await button(drawer, "Delete task").click();
  await button(drawer, "Confirm delete").click();
  await expect(
    page.getByRole("heading", { name: "Your first task starts here" }),
  ).toBeVisible();
  expect((await snapshot(page)).tasks).toHaveLength(0);
  await fits(page);
  clean();
});

test("isolated desktop and mobile members share one thread, while a third account cannot replay the invite", async ({
  page: alex,
  peers: { sam, mira },
}) => {
  const clean = monitor(alex, sam, mira);
  await signup(alex, "Alex");
  await button(alex, "Add task").click();
  await modal(alex).getByLabel("Task title").fill("Private outline");
  await button(modal(alex), "Add task").click();
  await expect(button(alex, /Private outline/)).toBeVisible();
  await createSpace(alex);
  const link = await inviteMember(alex, sam);
  expect((await snapshot(sam)).tasks).toHaveLength(0);

  await signup(mira, "Mira");
  await go(mira, "Spaces");
  await button(mira, "Join with an invite").click();
  await modal(mira).getByLabel("Invitation link or code").fill(link);
  await button(modal(mira), "Join space").click();
  await expect(modal(mira).getByRole("alert")).toContainText("no longer valid");
  await close(mira);
  await expect(
    mira.getByRole("heading", { name: "Make a plan together" }),
  ).toBeVisible();

  await button(alex, "Chat").click();
  await go(sam, "Chats");
  await expect(sam.getByLabel("Search conversations")).toBeVisible();
  await button(sam, /Research circle/).click();
  const composer = alex.getByRole("textbox", { name: "Message", exact: true });
  await expect(button(alex, "Send message")).toBeDisabled();
  await composer.fill("The group outline");
  await composer.press("End");
  await composer.press("Shift+Enter");
  await composer.pressSequentially("is ready.");
  await expect(composer).toHaveValue("The group outline\nis ready.");
  await composer.press("Enter");
  await expect(
    sam.getByRole("article").filter({ hasText: "The group outline is ready." }),
  ).toHaveCount(1);
  await sam
    .getByLabel("Message", { exact: true })
    .fill("I will review the outline.");
  await button(sam, "Send message").click();
  await expect(
    alex.getByRole("article").filter({ hasText: "I will review the outline." }),
  ).toHaveCount(1);
  await fits(sam);
  await button(sam, "Back to conversations").click();
  await button(sam, /Research circle/).click();
  await expect(sam.getByRole("article")).toHaveCount(2);
  await fits(alex);
  await button(sam, "Plan").click();
  await button(alex, "Plan").click();
  await button(alex, "Resources").click();
  await button(sam, "Resources").click();
  await button(alex, "Add link").click();
  await modal(alex).getByLabel("Link title").fill("Workshop notes");
  await modal(alex).getByLabel("URL").fill("ftp://example.org/");
  await button(modal(alex), "Add link").click();
  await expect(modal(alex).getByRole("alert")).toContainText("HTTP or HTTPS");
  await modal(alex).getByLabel("URL").fill("https://example.org/notes");
  await button(modal(alex), "Add link").click();
  const resource = sam.getByRole("link", { name: /Workshop notes/ });
  await expect(resource).toHaveAttribute("href", "https://example.org/notes");
  await expect(resource).toHaveAttribute("target", "_blank");
  await expect(resource).toHaveAttribute("rel", /noopener/);
  await fits(sam);
  await go(mira, "Chats");
  await expect(
    mira.getByRole("heading", { name: "Your conversations start in Spaces" }),
  ).toBeVisible();
  expect(await snapshot(mira)).toMatchObject({
    tasks: [],
    spaces: [],
    space_members: [],
    messages: [],
    resources: [],
    ai_suggestions: [],
  });
  clean();
});

test("a proposal stays pending until Sam approves, updates Today and records subsequent completion", async ({
  page: alex,
  peers: { sam },
}) => {
  const clean = monitor(alex, sam);
  await signup(alex, "Alex");
  await createSpace(alex);
  await inviteMember(alex, sam);
  await button(alex, "Add task").click();
  await modal(alex).getByLabel("Task title").fill("Prepare the workshop");
  await modal(alex).getByLabel("Assignee").selectOption({ label: "Sam" });
  await button(modal(alex), "Request confirmation").click();
  const review = modal(alex, "Review commitments");
  await expect(
    review.getByText("Awaiting approval", { exact: true }),
  ).toBeVisible();
  await expect(button(review, "Approve")).toHaveCount(0);
  await expect(button(sam, /Review commitments.*1/)).toBeVisible();
  expect((await snapshot(sam)).tasks).toEqual([]);
  await go(sam, "Today");
  await expect(
    sam.getByRole("heading", { name: "Needs your approval" }),
  ).toBeVisible();
  await button(sam, /Prepare the workshop/).click();
  await button(modal(sam), "Approve").click();
  await expect(review.getByText("Saved to the shared plan.")).toBeVisible();
  await close(sam);
  await close(alex);
  const row = button(alex, /Prepare the workshop/);
  await expect(row).toContainText("Sam");
  await expect(button(sam, /Prepare the workshop/)).toContainText(group);
  const original = (await snapshot(alex)).tasks[0];
  expect((await snapshot(sam)).tasks).toMatchObject([
    { id: original.id, version: 1, status: "open" },
  ]);
  await sam
    .getByRole("checkbox", { name: "Complete Prepare the workshop" })
    .click();
  await expect(row).toContainText("Completed");
  await row.click();
  await expect(
    modal(alex).getByRole("heading", { name: "Revision history" }),
  ).toBeVisible();
  await expect(modal(alex).getByText("Confirmed by Sam")).toBeVisible();
  await expect(
    modal(alex).getByText("Completed", { exact: true }),
  ).toBeVisible();
  expect((await snapshot(alex)).tasks).toMatchObject([
    { id: original.id, version: 2, status: "completed" },
  ]);
  await close(alex);
  await button(alex, /^Invite/).click();
  await button(modal(alex), "Remove").click();
  await button(modal(alex), "Confirm removal").click();
  await expect(button(modal(alex), "Remove")).toHaveCount(0);
  await expect.poll(async () => (await snapshot(sam)).spaces.length).toBe(0);
  await go(sam, "Spaces");
  await expect(
    sam.getByRole("heading", { name: "Make a plan together" }),
  ).toBeVisible();
  clean();
});

test("lost-send retry is idempotent and an unavailable AI provider leaves chat usable", async ({
  page,
}) => {
  const clean = monitor(page);
  await signup(page, "Alex");
  await createSpace(page);
  await button(page, "Chat").click();
  let analyses = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/analyze") analyses++;
  });
  // Deliver one real request to the server and drop only the response.
  await page.route(
    "**/api/action",
    async (route) => {
      const received = await route.fetch();
      expect(received.ok()).toBeTruthy();
      await route.abort("failed");
    },
    { times: 1 },
  );
  const input = page.getByLabel("Message", { exact: true });
  await input.fill("Could we discuss this?");
  await input.press("Enter");
  await button(page, "Retry send").click();
  await expect(input).toHaveValue("");
  await expect(page.getByRole("article")).toHaveCount(1);
  expect((await snapshot(page)).messages).toHaveLength(1);
  await button(page, /Review commitments/).click();
  await expect(modal(page).getByText(/50 recent messages/)).toBeVisible();
  expect(analyses).toBe(0);
  const unavailable = page.waitForResponse("**/api/analyze");
  await button(modal(page), "Analyze recent messages").click();
  expect((await unavailable).status()).toBe(503);
  await expect(modal(page).getByRole("alert")).toContainText(
    /model and API key/,
  );
  await expect(button(modal(page), "Retry analysis")).toBeEnabled();
  expect(analyses).toBe(1);
  await close(page);
  await input.fill("Follow-up message");
  await input.press("Enter");
  await expect(page.getByRole("article")).toHaveCount(2);
  expect((await snapshot(page)).ai_suggestions).toHaveLength(0);
  clean();
});

test.describe("phone layout", () => {
  test.use({ viewport: phone, isMobile: true, hasTouch: true });
  test("bottom destinations, search shortcut, full-height drawer and automated accessibility", async ({
    page,
  }) => {
    const clean = monitor(page);
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Welcome back" }),
    ).toBeVisible();
    await fits(page);
    await accessible(page);
    await signup(page, "Mira");
    const box = await nav(page).boundingBox();
    expect(box).toBeTruthy();
    expect(Math.round(box!.y + box!.height)).toBe(phone.height);
    await accessible(page);
    await button(page, "Add task").click();
    const sheet = modal(page, "Add task");
    await expect(sheet).toBeVisible();
    const size = await sheet.boundingBox();
    expect(size?.width).toBe(phone.width);
    expect(size?.height).toBe(phone.height);
    await fits(page);
    const task = "Reading " + "w".repeat(140);
    await sheet.getByLabel("Task title").fill(task);
    await button(sheet, "Add task").click();
    await expect(page.getByText(task, { exact: true })).toBeVisible();
    await fits(page);
    await page.keyboard.press("Control+k");
    const search = modal(page, "Search").getByRole("searchbox");
    await expect(search).toBeFocused();
    await search.fill("Reading");
    await expect(button(modal(page), /Reading/)).toBeVisible();
    await fits(page);
    await page.keyboard.press("Escape");
    for (const destination of ["Chats", "Spaces", "Today"] as const) {
      await go(page, destination);
      await expect(button(nav(page), destination)).toHaveAttribute(
        "aria-current",
        "page",
      );
      await fits(page);
    }
    clean();
  });
});
