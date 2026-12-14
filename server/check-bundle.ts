// Only compare bytes. Never display a credential or bundle fragment on failure.
import { parseEnv } from "node:util";
import { readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { buildClient } from "./client.ts";
import { build } from "vite";
let key = process.env.LLM_API_KEY;
try {
  key =
    parseEnv(await readFile("server/.env.local", "utf8")).LLM_API_KEY || key;
} catch {
  /* local config optional */
}
function inspect(file: string | Uint8Array) {
  const value = Buffer.from(file).toString("utf8");
  if (
    (key && key.length >= 10 && value.includes(key)) ||
    /LLM_API_KEY|SUPABASE_SERVICE_ROLE_KEY|gsk_[a-zA-Z0-9]{20,}/.test(value)
  )
    throw new Error(
      "Found a server credential or identifier in browser resources.",
    );
}
async function sourceFiles(dir = "."): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (
      [
        "node_modules",
        "dist",
        ".git",
        ".local",
        "test-results",
        "playwright-report",
      ].includes(entry.name)
    )
      continue;
    const name = dir + "/" + entry.name;
    if (entry.isDirectory()) result.push(...(await sourceFiles(name)));
    else if (
      entry.isFile() &&
      (!entry.name.startsWith(".env") || entry.name.endsWith(".example"))
    )
      result.push(name);
  }
  return result;
}
const tracked = existsSync(".git")
  ? execFileSync("git", ["ls-files", "-z"])
      .toString()
      .split("\0")
      .filter(Boolean)
  : await sourceFiles();
for (const path of tracked) {
  if (/(^|\/)\.env(\.|$)/.test(path) && !path.endsWith(".example"))
    throw new Error("Git tracks an environment file.");
  if (key && key.length >= 10 && (await readFile(path)).includes(key))
    throw new Error("A tracked file contains the server secret.");
}
for (const mode of [false, true]) {
  const web = await buildClient(mode);
  for (const f of web.values()) inspect(f.body);
}
process.env.VITE_SUPABASE_URL = "https://test.invalid";
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_example";
const hosted = await build({
  mode: "hosted",
  logLevel: "error",
  build: { write: false },
});
for (const output of [hosted].flat())
  if ("output" in output)
    for (const f of output.output)
      inspect(f.type === "chunk" ? f.code : f.source);
console.log(
  "PASS • Project sources, local, demo and hosted bundles checked. " +
    (key ? "Local secret comparison enabled." : "No key on disk."),
);
