import type { User, Data, Mutation } from "./model";
import type { Identity } from "../features/Auth";
import type { SupabaseClient } from "@supabase/supabase-js";
export const fictional = import.meta.env.MODE === "fictional";
export const local = import.meta.env.MODE === "localdev" || fictional;
let client: SupabaseClient;
async function cloud() {
  if (client) return client;
  const url = import.meta.env.VITE_SUPABASE_URL,
    key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key)
    throw new Error(
      "Hosted workspace is not configured. Set Supabase credentials or use pnpm dev for local mode.",
    );
  const { createClient } = await import("@supabase/supabase-js");
  return (client = createClient(url, key));
}
async function request<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(
    "/api/" + path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { cache: "no-store" },
  );
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || "Request failed. Please retry.");
  return result;
}
export async function session(): Promise<User | null> {
  if (local) return (await request<{ user: User | null }>("session")).user;
  const { data, error } = await (await cloud()).auth.getSession();
  if (error) throw error;
  return data.session
    ? { id: data.session.user.id, email: data.session.user.email! }
    : null;
}
export async function authenticate(create: boolean, d: Identity) {
  if (local) {
    await request(create ? "signup" : "login", d);
    return false;
  }
  const auth = (await cloud()).auth;
  const credentials = { email: d.email, password: d.password };
  const { data, error } = create
    ? await auth.signUp({
        ...credentials,
        options: {
          data: { display_name: d.display_name, timezone: d.timezone },
        },
      })
    : await auth.signInWithPassword(credentials);
  if (error) throw error;
  return !data.session;
}
export async function logout() {
  if (local) await request("logout", {});
  else {
    const { error } = await (await cloud()).auth.signOut({ scope: "local" });
    if (error) throw error;
  }
}
const tables = {
  profiles: "id",
  settings: "id",
  spaces: "id",
  space_members: "space_id",
  tasks: "id",
  subtasks: "id",
  messages: "id",
  resources: "id",
  ai_suggestions: "id",
  suggestion_approvals: "suggestion_id",
  task_history: "id",
};
export async function load(): Promise<Data> {
  if (local) return request<Data>("data");
  const sb = await cloud();
  return Object.fromEntries(
    await Promise.all(
      Object.entries(tables).map(async ([table, col]) => {
        const rows: unknown[] = [];
        for (let offset = 0; ; offset += 500) {
          let query = sb.from(table).select("*").order(col);
          if (table === "space_members" || table === "suggestion_approvals")
            query = query.order("user_id");
          const { data, error } = await query.range(offset, offset + 499);
          if (error) throw new Error(error.message);
          rows.push(...data);
          if (data.length < 500) break;
        }
        return [table, rows];
      }),
    ),
  ) as Data;
}
export const action: Mutation = async (action, data) => {
  if (local) return request("action", { action, data });
  const r = await (await cloud()).rpc("cg_action", { action, data });
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
export function watch(
  id: string,
  refresh: () => void,
  lost: () => void,
  signout: () => void,
) {
  if (local) {
    const feed = new EventSource("/api/events");
    feed.onmessage = refresh;
    feed.onopen = refresh;
    feed.onerror = lost;
    return () => feed.close();
  }
  const channel = client
    .channel("updates-" + id)
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "sync_events",
        filter: "id=eq." + id,
      },
      refresh,
    )
    .subscribe((status) => {
      if (status === "SUBSCRIBED") refresh();
      else if (status !== "CLOSED") lost();
    });
  const { data } = client.auth.onAuthStateChange((event, s) => {
    if (event === "SIGNED_OUT" || (s && s.user.id !== id)) signout();
  });
  return () => {
    void client.removeChannel(channel);
    data.subscription.unsubscribe();
  };
}
export async function analyze(
  space_id: string,
): Promise<{
  saved: number;
  skipped: number;
  duplicates: number;
  dismissed?: number;
}> {
  if (local) return request("analyze", { space_id });
  const res = await (
    await cloud()
  ).functions.invoke("analyze-commitments", { body: { space_id } });
  if (res.error) {
    const detail = await res.error.context?.json?.().catch(() => null);
    throw new Error(detail?.error || "AI review is unavailable. Please retry.");
  }
  return res.data;
}
