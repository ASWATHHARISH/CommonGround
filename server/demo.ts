// Explicit opt-in, disposable workspace. No generated proposal or approval is seeded.
import { signUp } from "./auth.ts";
import { actionAs } from "./db.ts";
import { calendar } from "../src/lib/model.ts";

export async function seedFictionalWorkspace() {
  if (process.env.CG_TEST !== "1")
    throw new Error("Demo data requires an ephemeral workspace.");
  const password = process.env.CG_DEMO_PASSWORD;
  if (!password || password.length < 8)
    throw new Error("Set CG_DEMO_PASSWORD for the disposable local demo.");
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const account = (display_name: string) =>
    signUp({
      email: display_name.split(" ")[0].toLowerCase() + "@example.test",
      display_name,
      timezone,
      password,
    });
  const { id: alex } = await account("Alex Park"),
    { id: sam } = await account("Sam Rivera");
  await account("Mira Shah");
  const day = (offset: number) =>
    calendar(timezone, new Date(Date.now() + offset * 86400000));
  const run = async (
    who: string,
    action: string,
    data: Record<string, unknown>,
  ) => (await actionAs(who, action, data)) as Record<string, string>;
  const space = async (name: string, description: string) => {
    const { id } = await run(alex, "create_space", { name, description });
    const { token } = await run(alex, "invite", { space_id: id });
    await run(sam, "join", { token });
    return id;
  };
  const studio = await space(
    "Studio launch",
    "A shared plan for our first product demo.",
  );
  const reading = await space(
    "Book club",
    "Reading, notes and our next meetup.",
  );
  const say = (who: string, space_id: string, body: string) =>
    run(who, "send", {
      space_id,
      body,
      client_message_id: crypto.randomUUID(),
    });
  const task = async (
    title: string,
    offset: number,
    space_id: string | null = null,
    priority = "normal",
    steps: string[] = [],
  ) =>
    run(alex, "create_task", {
      space_id,
      title,
      due_date: day(offset),
      priority,
      assignee_id: alex,
      subtasks: steps.map((title, i) => ({ title, completed: i === 0 })),
    });
  await task("Send the research summary", -1, null, "high");
  await task("Pick up library books", 0);
  await task("Review the welcome screens", 0, studio, "high", [
    "Read feedback",
    "Check mobile layout",
    "Send notes",
  ]);
  await task("Write discussion questions", 0, reading);
  const done = await task("Book a study room", 0);
  await run(alex, "toggle_task", { id: done.id, version: 1, completed: true });
  await task("Practice the walkthrough", 1, studio);
  await task("Choose our next read", 3, reading);
  await task("Renew library membership", 6);
  await say(sam, reading, "The library has a few extra copies available.");
  await say(alex, reading, "Great, I’ll bring the discussion notes.");
  await say(
    alex,
    studio,
    "The welcome screens are ready for review. How are we looking for the demo?",
  );
  await say(sam, studio, "I'll finish the backend by " + day(3) + ".");
  await say(alex, studio, "I'll prepare the demo by " + day(4) + ".");
  await run(alex, "resource", {
    space_id: studio,
    title: "Accessibility reference",
    url: "https://www.w3.org/WAI/",
  });
  console.log(
    "Fictional demo only • alex@example.test, sam@example.test or mira@example.test",
  );
}
