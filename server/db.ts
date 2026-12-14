import { PGlite, types, type Row } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";

// Real Postgres policies, constraints and RPCs in a single-user WASM engine.
// Only the development server has privileged access to this connection.
export let pool: PGlite;
let lockPath: string | undefined;

async function claimDataDirectory() {
  if (process.env.VITEST || process.env.CG_TEST === "1") return "memory://";
  const base = resolve(".local");
  const dir = resolve(process.env.CG_PGDATA || ".local/postgres");
  if (!dir.startsWith(base + sep))
    throw new Error("CG_PGDATA must be inside .local");
  await mkdir(base, { recursive: true, mode: 0o700 });
  const lock = dir + ".lock";
  try {
    await writeFile(lock, String(process.pid), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const pid = Number(await readFile(lock, "utf8"));
    try {
      process.kill(pid, 0);
      throw new Error("Another process is using this CommonGround database.");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
    }
    await rm(lock);
    await writeFile(lock, String(process.pid), { flag: "wx", mode: 0o600 });
  }
  lockPath = lock;
  return dir;
}

const bootstrap = `
  create role authenticated nologin;
  create role anon nologin;
  create schema auth;
  create schema extensions;
  create extension pgcrypto with schema extensions;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    raw_user_meta_data jsonb not null default '{}',
    email text unique,
    password_hash text
  );
  create table auth.sessions (
    token_hash text primary key,
    user_id uuid not null references auth.users on delete cascade,
    expires_at timestamptz not null default now() + interval '7 days'
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid
  $$;
  grant usage on schema auth to authenticated, anon;
  create table auth.migrations (name text primary key, digest text not null);
`;

export async function startDB() {
  if (pool && !pool.closed) return;
  const dataDir = await claimDataDirectory();
  try {
    pool = await PGlite.create({
      dataDir,
      extensions: { pgcrypto },
      parsers: { [types.DATE]: (value) => value },
    });
    const init = await pool.query<{ ready: boolean }>(
      "select to_regclass('auth.migrations') is not null as ready",
    );
    if (!init.rows[0].ready) await pool.transaction((tx) => tx.exec(bootstrap));
    const root = resolve("supabase/migrations");
    const files = (await readdir(root))
      .filter((file) => file.endsWith(".sql"))
      .sort();
    for (const filename of files) {
      const sql = await readFile(resolve(root, filename), "utf8");
      const digest = createHash("sha256").update(sql).digest("hex");
      const prior = await pool.query<{ digest: string }>(
        "select digest from auth.migrations where name = $1",
        [filename],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].digest !== digest) {
          throw new Error(
            `Migration ${filename} changed. Use a fresh CG_PGDATA directory or add a new migration.`,
          );
        }
        continue;
      }
      await pool.transaction(async (tx) => {
        await tx.exec(sql);
        await tx.query("insert into auth.migrations values ($1,$2)", [
          filename,
          digest,
        ]);
      });
    }
  } catch (error) {
    await stopDB();
    throw error;
  }
}

export async function stopDB() {
  if (pool && !pool.closed) await pool.close();
  if (lockPath) await rm(lockPath, { force: true });
  lockPath = undefined;
}

// Never pass user SQL. All external values go in bind parameters.
// SET LOCAL and set_config(..., true) are scoped to one transaction.
export function asUser<T = Row>(
  userId: string,
  sql: string,
  params: unknown[] = [],
) {
  return pool.transaction(async (tx) => {
    await tx.query("set local role authenticated");
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [
      userId,
    ]);
    return tx.query<T>(sql, params);
  });
}

export async function actionAs(
  userId: string,
  action: string,
  data: Record<string, unknown>,
) {
  return (
    await asUser<{ result: unknown }>(
      userId,
      "select public.cg_action($1, $2::jsonb) as result",
      [action, JSON.stringify(data)],
    )
  ).rows[0].result;
}
