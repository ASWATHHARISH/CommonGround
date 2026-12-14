import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { pool } from "./db.ts";

// Local accounts only. Production identity is handled by Supabase Auth.
export type User = { id: string; email: string };
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const identity = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(128),
});
const registration = identity.extend({
  display_name: z.string().trim().min(1).max(60),
  timezone: z.string().trim().min(1).max(80).default("UTC"),
});

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(
      password,
      salt,
      64,
      { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, key) => {
        if (error) reject(error);
        else resolve(key);
      },
    );
  });
}

const attempts: number[] = [];
function limitAuthentication() {
  const now = Date.now();
  while (attempts.length && attempts[0] < now - 60_000) attempts.shift();
  // All clients are on the same machine. Bound the CPU cost even for unknown emails.
  if (attempts.length >= 30)
    throw new ApiError(429, "Too many attempts. Try again in a minute.");
  attempts.push(now);
}

export async function signUp(data: unknown): Promise<User> {
  const signup = registration.safeParse(data);
  if (!signup.success)
    throw new ApiError(
      400,
      "Enter a name, valid email and password of 8–128 characters.",
    );
  limitAuthentication();
  const { email, password, display_name, timezone } = signup.data;
  const salt = randomBytes(16).toString("hex");
  const key = await derive(password, salt);
  const result = await pool.query<User>(
    `
    insert into auth.users (email,password_hash,raw_user_meta_data)
    values ($1,$2,$3::jsonb) on conflict(email) do nothing returning id,email
  `,
    [
      email,
      salt + ":" + key.toString("hex"),
      JSON.stringify({ display_name, timezone }),
    ],
  );
  if (!result.rows.length)
    throw new ApiError(
      409,
      "Could not create the account. If you already registered, try signing in.",
    );
  return result.rows[0];
}

export async function signIn(data: unknown): Promise<User> {
  const input = identity.safeParse(data);
  const invalid = new ApiError(401, "Check your email and password.");
  if (!input.success) throw invalid;
  limitAuthentication();
  const { email, password } = input.data;
  const { rows } = await pool.query<User & { password_hash: string }>(
    "select id,email,password_hash from auth.users where email=$1",
    [email],
  );
  const [salt, expected] = rows[0]?.password_hash?.split(":") ?? [
    randomBytes(16).toString("hex"),
    "",
  ];
  const key = await derive(password, salt);
  if (!expected || !timingSafeEqual(key, Buffer.from(expected, "hex")))
    throw invalid;
  return { id: rows[0].id, email };
}

const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");
export async function openSession(userId: string) {
  const token = randomBytes(32).toString("hex");
  await pool.query("delete from auth.sessions where expires_at <= now()");
  await pool.query(
    "insert into auth.sessions (token_hash,user_id) values($1,$2)",
    [digest(token), userId],
  );
  return token;
}
export async function getSession(token: string): Promise<User | null> {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const found = await pool.query<User>(
    `
    select u.id,u.email from auth.users u join auth.sessions s on s.user_id=u.id
    where s.token_hash=$1 and s.expires_at>now()
  `,
    [digest(token)],
  );
  return found.rows[0] ?? null;
}
export async function closeSession(token: string) {
  if (token)
    await pool.query("delete from auth.sessions where token_hash=$1", [
      digest(token),
    ]);
}
