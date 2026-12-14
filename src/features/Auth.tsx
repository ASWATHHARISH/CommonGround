import { useState } from "react";
import { Brand, ErrorLine, useBusy } from "../components/ui";
export type Identity = {
  email: string;
  password: string;
  display_name: string;
  timezone: string;
};
export function Auth({
  local,
  authenticate,
  invite,
}: {
  local: boolean;
  authenticate: (create: boolean, details: Identity) => Promise<boolean>;
  invite: boolean;
}) {
  const [create, change] = useState(false),
    [sent, confirm] = useState(false);
  const { busy, error, run, setError } = useBusy();
  return (
    <main className="entry">
      <div className="auth">
        <Brand />
        <div className="card">
          <h1>{create ? "Create your account" : "Welcome back"}</h1>
          <p>
            {invite
              ? "Sign in or create an account to join the space."
              : create
                ? "Make plans. Stay connected. Move forward together."
                : "Sign in to CommonGround."}
          </p>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              const d = new FormData(e.currentTarget);
              void run(async () =>
                confirm(
                  await authenticate(create, {
                    email: String(d.get("email")).trim(),
                    password: String(d.get("password")),
                    display_name: String(d.get("name") || "").trim(),
                    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                  }),
                ),
              );
            }}
          >
            {create && (
              <label>
                Display name
                <input
                  required
                  name="name"
                  autoComplete="name"
                  maxLength={60}
                  pattern=".*\S.*"
                />
              </label>
            )}
            <label>
              Email
              <input
                name="email"
                type="email"
                autoComplete="email"
                required
                maxLength={254}
              />
            </label>
            <label>
              Password
              <input
                type="password"
                name="password"
                autoComplete={create ? "new-password" : "current-password"}
                minLength={create ? 8 : 1}
                maxLength={128}
                required
              />
              {create && <small>Use at least 8 characters.</small>}
            </label>
            {sent && (
              <p role="status">
                Check your email to confirm your account before signing in.
              </p>
            )}
            <ErrorLine error={error} />
            <button disabled={busy} className="primary">
              {busy ? "Please wait…" : create ? "Create account" : "Sign in"}
            </button>
          </form>
          <button
            className="text switch"
            onClick={() => {
              change(!create);
              confirm(false);
              setError("");
            }}
          >
            {create ? "Already registered? Sign in" : "Create an account"}
          </button>
        </div>
        {!local && (
          <small>
            Demonstration environment · Use the reviewer accounts provided
            privately and fictional data only. Email registration is limited to
            the project team.
          </small>
        )}
        {local && (
          <small>
            {import.meta.env.MODE === "fictional"
              ? "Fictional demo · Use alex@example.test, sam@example.test or mira@example.test with your local demo password. Resets on restart."
              : "Local workspace · Use fictional details. Any member can send shared content to the AI provider during a review."}
          </small>
        )}
      </div>
    </main>
  );
}
