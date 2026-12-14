import process from "node:process";
const { VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: key } = process.env;
if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url ?? "") ||
    !/^sb_publishable_[A-Za-z0-9_-]{16,}$/.test(key ?? "")) {
  throw new Error("Provide the Supabase HTTPS project origin and its public publishable key.");
}
// Vercel also supplies deployment metadata. Only forward the two public settings.
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (key.startsWith("VITE_") &&
      !["VITE_SUPABASE_URL", "VITE_SUPABASE_PUBLISHABLE_KEY"].includes(key))
    delete env[key];
}
const { spawnSync } = await import("node:child_process");
const build = spawnSync("pnpm", ["run", "build"], { env, stdio: "inherit" });
process.exitCode = build.status ?? 1;
