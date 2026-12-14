import { Review } from "./features/LivingPlans";
import { Spaces, SpaceDialog } from "./features/Spaces";
import { Chats, useChatDrafts } from "./features/Chats";
import { useCallback, useEffect, useRef, useState } from "react";
import { LogOut } from "lucide-react";
import { Auth } from "./features/Auth";
import { TaskForm, Today } from "./features/Tasks";
import {
  Shell,
  SyncWarning,
  Drawer,
  useBusy,
  ErrorLine,
  message,
  type Page,
} from "./components/ui";
import * as api from "./lib/api";
import {
  calendar,
  type User,
  type Panel,
  type Context,
  type Data,
} from "./lib/model";
function Profile({ c, exit }: { c: Context; exit: () => void }) {
  const { busy, error, run } = useBusy();
  return (
    <Drawer title="Profile and settings" close={() => c.open(null)}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const d = new FormData(e.currentTarget);
          void run(async () => {
            await c.mutate("profile", Object.fromEntries(d));
            c.open(null);
            c.notice("Profile saved");
          });
        }}
      >
        <p>{c.user.email}</p>
        <label>
          Display name
          <input
            name="display_name"
            required
            maxLength={60}
            defaultValue={c.name(c.user.id)}
          />
        </label>
        <label>
          Time zone
          <select name="timezone" defaultValue={c.tz}>
            {[
              ...new Set([c.tz, "UTC", ...Intl.supportedValuesOf("timeZone")]),
            ].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        <button disabled={busy} className="primary">
          Save changes
        </button>
        <h3>Privacy</h3>
        <p>
          Private tasks are visible only to you. Members of a space can see its
          messages, shared tasks, proposals and links. Any member can request an
          AI review. This sends recent messages, open tasks, member names and
          IDs, and the reviewer’s time zone to the configured provider.
        </p>
        {api.local && (
          <p>
            Local workspace on this device. Use fictional information for
            testing.
          </p>
        )}
        <ErrorLine error={error} />
        <button
          type="button"
          disabled={busy}
          className="danger"
          onClick={() =>
            run(async () => {
              await api.logout();
              exit();
            })
          }
        >
          <LogOut />
          Sign out
        </button>
      </form>
    </Drawer>
  );
}
function Search({ c }: { c: Context }) {
  const [q, set] = useState("");
  const matches = (x: string) =>
    x.toLowerCase().includes(q.trim().toLowerCase());
  const spaces = c.db.spaces.filter((s) => matches(s.name));
  const tasks = c.db.tasks.filter((t) => !t.archived_at && matches(t.title));
  return (
    <Drawer title="Search" close={() => c.open(null)}>
      <label>
        Find a task or space
        <input
          data-focus
          type="search"
          value={q}
          onChange={(e) => set(e.target.value)}
          placeholder="Search by title"
        />
      </label>
      <div className="results">
        {spaces.map((s) => (
          <button key={s.id} onClick={() => c.visit("Spaces", s.id)}>
            {s.name}
            <small>Space</small>
          </button>
        ))}
        {tasks.map((t) => (
          <button key={t.id} onClick={() => c.open({ kind: "task", task: t })}>
            {t.title}
            <small>
              {c.db.spaces.find((s) => s.id === t.space_id)?.name || "Private"}
            </small>
          </button>
        ))}
        {!tasks.length && !spaces.length && <p>No matches found.</p>}
      </div>
    </Drawer>
  );
}
function Workspace({
  user,
  exit,
  invite,
  clearInvite,
}: {
  user: User;
  exit: () => void;
  invite: string;
  clearInvite: () => void;
}) {
  const [spaceId, select] = useState<string>(),
    [evidence, highlight] = useState<{ id: string }>();

  const [page, setPage] = useState<Page>("Today"),
    [panel, open] = useState<Panel | null>(invite ? { kind: "join" } : null);
  const [db, setDB] = useState<Data>(),
    [error, setError] = useState(""),
    [note, notice] = useState(""),
    [now, tick] = useState(new Date());
  const drafts = useChatDrafts(db?.spaces);
  const latest = useRef(0);
  useEffect(() => {
    if (invite) open((current) => current || { kind: "join" });
  }, [invite, panel?.kind]);
  const refresh = useCallback(async () => {
    const version = ++latest.current;
    try {
      if (api.local && (await api.session())?.id !== user.id) {
        exit();
        return;
      }
      const value = await api.load();
      if (version === latest.current) {
        if (!value.profiles.some((p) => p.id === user.id)) {
          exit();
          return;
        }
        setDB(value);
        setError("");
        open((p) => {
          const id =
            p?.kind === "task"
              ? p.task?.space_id || p.space
              : p && "space" in p
                ? p.space
                : null;
          return id && !value.spaces.some((s) => s.id === id) ? null : p;
        });
      }
    } catch (e) {
      if (version === latest.current) setError("Could not sync. " + message(e));
    }
  }, [exit, user.id]);
  useEffect(() => {
    void refresh();
    const lost = () => setError("Connection lost. Reconnecting…");
    const update = () => {
      tick(new Date());
      void refresh();
    };
    const stop = api.watch(
      user.id,
      update,
      () => {
        lost();
        if (api.local)
          void api
            .session()
            .then((u) => {
              if (u?.id !== user.id) exit();
            })
            .catch(() => {});
      },
      exit,
    );
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        open((p) => p || { kind: "search" });
      }
    };
    window.addEventListener("keydown", key);
    window.addEventListener("online", update);
    window.addEventListener("offline", lost);
    window.addEventListener("focus", update);
    const timer = setInterval(update, 45000);
    return () => {
      stop();
      clearInterval(timer);
      window.removeEventListener("keydown", key);
      window.removeEventListener("online", update);
      window.removeEventListener("offline", lost);
      window.removeEventListener("focus", update);
    };
  }, [exit, refresh, user.id]);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => notice(""), 3600);
    return () => clearTimeout(timer);
  }, [note]);
  const alert = error && (
    <div className="sync error" role="alert">
      {error}
      <button onClick={refresh}>Retry</button>
    </div>
  );
  if (!db)
    return (
      <main className="entry">
        {alert || <p role="status">Loading your workspace…</p>}
      </main>
    );
  let tz = db.settings.find((s) => s.id === user.id)?.timezone || "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
  } catch {
    tz = "UTC";
  }
  const c: Context = {
    user,
    db,
    tz,
    today: calendar(tz, now),
    name: (id) =>
      db.profiles.find((p) => p.id === id)?.display_name || "Former member",
    mutate: async (action, data) => {
      const result = await api.action(action, data);
      await refresh();
      return result;
    },
    visit: (page, id, source) => {
      if (panel?.kind === "join") clearInvite();
      open(null);
      setPage(page);
      select(id);
      highlight(source ? { id: source } : undefined);
      window.scrollTo(0, 0);
    },
    open: (next) => {
      if (panel?.kind === "join" && !next) clearInvite();
      open(next);
    },
    notice,
    refresh,
  };
  const space = db.spaces.find((s) => s.id === spaceId);
  return (
    <SyncWarning.Provider value={alert}>
      <Shell
        page={page}
        name={c.name(user.id)}
        go={c.visit}
        profile={() => open({ kind: "profile" })}
        search={() => open({ kind: "search" })}
        local={api.local}
      >
        {!panel && alert}
        {page === "Today" ? (
          <Today c={c} />
        ) : page === "Chats" ? (
          <Chats c={c} space={space} evidence={evidence} drafts={drafts} />
        ) : (
          <Spaces key={spaceId} c={c} space={space} />
        )}
        {panel &&
          ["members", "link", "join", "createSpace"].includes(panel.kind) && (
            <SpaceDialog
              key={panel.kind === "join" ? invite : panel.kind}
              panel={panel}
              c={c}
              token={invite}
            />
          )}
        {panel?.kind === "review" && (
          <Review c={c} id={panel.space} proposal={panel.proposal} />
        )}
        {panel?.kind === "task" && (
          <TaskForm c={c} task={panel.task} space={panel.space} />
        )}
        {panel?.kind === "profile" && <Profile c={c} exit={exit} />}
        {panel?.kind === "search" && <Search c={c} />}
        {note && (
          <div role="status" className="toast">
            {note}
          </div>
        )}
      </Shell>
    </SyncWarning.Provider>
  );
}
export default function App() {
  function takeInvitation() {
    const token =
      new URLSearchParams(location.hash.slice(1)).get("invite") || "";
    if (token)
      history.replaceState(null, "", location.pathname + location.search);
    return token;
  }
  const [invite, clearInvite] = useState(takeInvitation);
  useEffect(() => {
    const onInvite = () => {
      const token = takeInvitation();
      if (token) clearInvite(token);
    };
    window.addEventListener("hashchange", onInvite);
    return () => window.removeEventListener("hashchange", onInvite);
  }, []);
  const [user, set] = useState<User | null>(),
    [error, setError] = useState("");
  const exit = useCallback(() => {
    clearInvite("");
    set(null);
  }, []);
  async function reload() {
    setError("");
    try {
      set(await api.session());
    } catch (e) {
      setError(message(e));
    }
  }
  useEffect(() => {
    void reload();
  }, []);
  if (user === undefined)
    return (
      <main className="entry">
        {error ? (
          <div>
            <ErrorLine error={error} />
            <button onClick={reload}>Retry</button>
          </div>
        ) : (
          <p role="status">Opening CommonGround…</p>
        )}
      </main>
    );
  if (!user)
    return (
      <Auth
        local={api.local}
        invite={!!invite}
        authenticate={async (create, d) => {
          const sent = await api.authenticate(create, d);
          if (!sent) await reload();
          return sent;
        }}
      />
    );
  return (
    <Workspace
      clearInvite={() => clearInvite("")}
      invite={invite}
      key={user.id}
      user={user}
      exit={exit}
    />
  );
}
