import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });

test("drafts survive filters, task views, mobile navigation and a lost acknowledgement, and clear at logout", async ({
  page,
}) => {
  const email = "drafts-" + randomUUID() + "@example.test";
  const password = randomUUID();
  await page.goto("/");
  await button(page, "Create an account").click();
  await page.getByLabel("Display name").fill("Alex");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel(/^Password/).fill(password);
  await button(page, "Create account").click();
  for (const name of ["Studio launch", "Book club"]) {
    await button(page, "Spaces").click();
    await button(page, "New space").click();
    await page.getByLabel("Space name").fill(name);
    await button(page, "Create space").click();
    await expect(
      page.getByRole("heading", { name, exact: true }),
    ).toBeVisible();
  }

  await button(page, "Chats").click();
  const compose = page.getByLabel("Message", { exact: true });
  const search = page.getByLabel("Search conversations");
  const heading = page.getByRole("heading", {
    name: /^(Studio launch|Book club)$/,
  });
  const first = await heading.innerText();
  const second = first === "Studio launch" ? "Book club" : "Studio launch";
  const firstButton = () => button(page, new RegExp("^" + first));
  const secondButton = () => button(page, new RegExp("^" + second));

  await compose.fill("First unsent\nsecond line");
  await search.fill(second);
  await expect(heading).toHaveText(second);
  await expect(compose).toHaveValue("");
  await compose.fill("Other draft");
  await search.fill("No match");
  await expect(page.getByText("No conversations found.")).toBeVisible();
  await search.clear();
  await expect(compose).toHaveValue("First unsent\nsecond line");
  await firstButton().click();
  await button(page, "Plan").click();
  await button(page, "Chat").click();
  await expect(compose).toHaveValue("First unsent\nsecond line");

  // Drop just the reply. The real server has already stored this message.
  await page.route(
    "**/api/action",
    async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBeTruthy();
      await route.abort("failed");
    },
    { times: 1 },
  );
  await compose.press("Enter");
  await expect(button(page, "Retry send")).toBeVisible();
  await secondButton().click();
  await expect(compose).toHaveValue("Other draft");
  await expect(button(page, "Retry send")).toHaveCount(0);
  await button(page, "Today").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, "Chats").click();
  await firstButton().click();
  await expect(compose).toHaveValue("First unsent\nsecond line");
  await button(page, "Retry send").click();
  await expect(compose).toHaveValue("");
  await expect(page.getByRole("article")).toHaveCount(1);
  await button(page, "Back to conversations").click();
  await secondButton().click();
  await expect(compose).toHaveValue("Other draft");

  await button(page, /^Profile and settings/).click();
  await button(page, "Sign out").click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel(/^Password/).fill(password);
  await button(page, "Sign in").click();
  await button(page, "Chats").click();
  await secondButton().click();
  await expect(compose).toHaveValue("");
});
