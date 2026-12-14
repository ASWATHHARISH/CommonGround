import { ReviewAction } from "./LivingPlans";
import { useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  Layers3,
  Link2,
  MessagesSquare,
  Plus,
  UserPlus,
  Users,
} from "lucide-react";
import { Drawer, Empty, ErrorLine, useBusy, Avatar } from "../components/ui";
import { timestamp, type Context, type Panel, type Space } from "../lib/model";
import { TaskRow } from "./Tasks";
export const members = (c: Context, id: string) =>
  c.db.space_members.filter((m) => m.space_id === id);
const owner = (c: Context, id: string) =>
  members(c, id).some((m) => m.role === "owner" && m.user_id === c.user.id);
export const people = (n: number) => n + " member" + (n === 1 ? "" : "s");
export function Spaces({ c, space }: { c: Context; space?: Space }) {
  const [links, showLinks] = useState(false);
  if (!space)
    return (
      <>
        <header className="page-head">
          <h1>Spaces</h1>
          <button
            className="primary"
            onClick={() => c.open({ kind: "createSpace" })}
          >
            <Plus />
            New space
          </button>
        </header>
        {!c.db.spaces.length ? (
          <div className="card">
            <Empty icon={Layers3} title="Make a plan together">
              <p>
                Create a space for a project or join with a private invitation.
              </p>
            </Empty>
          </div>
        ) : (
          <div className="space-grid">
            {c.db.spaces.map((s) => {
              const group = members(c, s.id),
                open = c.db.tasks.filter(
                  (t) =>
                    t.space_id === s.id &&
                    !t.archived_at &&
                    t.status === "open",
                ).length;
              return (
                <button
                  key={s.id}
                  className="card space-tile"
                  onClick={() => c.visit("Spaces", s.id)}
                >
                  <span className="bar">
                    <Layers3 />
                    <ChevronRight />
                  </span>
                  <strong>{s.name}</strong>
                  <span className="tile-desc">{s.description}</span>
                  <span className="meta">
                    {people(group.length)} · {open} open{" "}
                    {open === 1 ? "task" : "tasks"}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <button className="text mt-4" onClick={() => c.open({ kind: "join" })}>
          <Link2 />
          Join with an invite
        </button>
      </>
    );
  const id = space.id;
  const tasks = c.db.tasks
    .filter((t) => t.space_id === id && !t.archived_at)
    .sort(
      (a, b) =>
        b.status.localeCompare(a.status) ||
        (a.due_date || "z").localeCompare(b.due_date || "z") ||
        b.created_at.localeCompare(a.created_at),
    );
  const archived = c.db.tasks.filter((t) => t.space_id === id && t.archived_at);
  const resources = c.db.resources
    .filter((r) => r.space_id === id)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  return (
    <>
      <button
        aria-label="Back to spaces"
        className="crumb"
        onClick={() => c.visit("Spaces")}
      >
        <ArrowLeft />
        Spaces
      </button>
      <header className="page-head space-title">
        <div>
          <h1>{space.name}</h1>
          {space.description && <p>{space.description}</p>}
        </div>
        <button
          className="outline"
          onClick={() => c.open({ kind: "members", space: id })}
        >
          {owner(c, id) ? <UserPlus /> : <Users />}
          {owner(c, id) ? "Invite · " : ""}
          {people(members(c, id).length)}
        </button>
      </header>
      <div className="space-tabs">
        <button aria-pressed={!links} onClick={() => showLinks(false)}>
          Plan
        </button>
        <button onClick={() => c.visit("Chats", id)}>
          <MessagesSquare />
          Chat
        </button>
        <button aria-pressed={links} onClick={() => showLinks(true)}>
          Resources
        </button>
      </div>
      {!links && <ReviewAction c={c} id={id} />}
      {links ? (
        <>
          <div className="bar">
            <h2>Shared links</h2>
            <button
              className="primary"
              onClick={() => c.open({ kind: "link", space: id })}
            >
              <Plus />
              Add link
            </button>
          </div>
          <div className="card">
            {!resources.length ? (
              <Empty icon={Link2} title="No links yet">
                <p>Share a useful reference with everyone in this space.</p>
              </Empty>
            ) : (
              resources.map((r) => (
                <a
                  className="resource"
                  key={r.id}
                  href={r.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Link2 />
                  <span>
                    <strong>{r.title}</strong>
                    <small>
                      {URL.canParse(r.url)
                        ? new URL(r.url).hostname
                        : "Shared link"}{" "}
                      · {c.name(r.created_by)} · {timestamp(r.created_at, c.tz)}
                    </small>
                  </span>
                  <ArrowUpRight />
                </a>
              ))
            )}
          </div>
        </>
      ) : (
        <>
          <div className="bar">
            <h2>Shared tasks</h2>
            <button
              className="primary"
              onClick={() => c.open({ kind: "task", space: id })}
            >
              <Plus />
              Add task
            </button>
          </div>
          <div className="card">
            {tasks.length ? (
              tasks.map((t) => <TaskRow key={t.id} c={c} t={t} inSpace />)
            ) : (
              <Empty icon={Layers3} title="Start a shared plan">
                <p>Add the first task or invite someone to join.</p>
              </Empty>
            )}
          </div>
          {!!archived.length && (
            <details className="results">
              <summary>Archived tasks ({archived.length})</summary>
              {archived.map((t) => (
                <button
                  key={t.id}
                  onClick={() => c.open({ kind: "task", task: t })}
                >
                  {t.title}
                  <small>View history</small>
                </button>
              ))}
            </details>
          )}
        </>
      )}
    </>
  );
}
export function SpaceDialog({
  c,
  panel,
  token,
}: {
  c: Context;
  panel: Panel;
  token: string;
}) {
  const { busy, error, run } = useBusy(),
    [link, setLink] = useState(""),
    [expires, expiry] = useState(""),
    [copied, copy] = useState(false),
    [remove, confirm] = useState("");
  const close = () => c.open(null);
  const id = ("space" in panel && panel.space) || "";
  if (panel.kind === "members")
    return (
      <Drawer title="Members" close={close}>
        <div className="stack">
          <p>
            Everyone in this space can see its messages, shared tasks and links.
          </p>
          {members(c, id).map((m) => (
            <div className="member" key={m.user_id}>
              <Avatar name={c.name(m.user_id)} />
              <div>
                {c.name(m.user_id)}
                <small>{m.role === "owner" ? "Owner" : "Member"}</small>
              </div>
              {owner(c, id) && m.role !== "owner" && (
                <button className="danger" onClick={() => confirm(m.user_id)}>
                  Remove
                </button>
              )}
            </div>
          ))}
          {remove && (
            <div className="confirm">
              <p>
                Remove {c.name(remove)}? Complete or reassign open tasks first.
                Completed tasks will be archived and all unused invites revoked.
              </p>
              <button
                disabled={busy}
                className="danger"
                onClick={() =>
                  run(async () => {
                    await c.mutate("remove_member", {
                      space_id: id,
                      user_id: remove,
                    });
                    copy(false);
                    setLink("");
                    confirm("");
                  })
                }
              >
                Confirm removal
              </button>
              <button onClick={() => confirm("")}>Cancel</button>
            </div>
          )}
          {owner(c, id) &&
            (link ? (
              <>
                <label>
                  One-use invitation
                  <input
                    readOnly
                    value={link}
                    onFocus={(e) => e.target.select()}
                  />
                </label>
                <small>
                  Expires {timestamp(expires, c.tz)}. Copy it before closing
                  this window.
                </small>
                <button
                  className="primary"
                  onClick={() =>
                    run(async () => {
                      try {
                        await navigator.clipboard.writeText(link);
                      } catch {
                        throw new Error(
                          "Select the invitation above and copy it manually.",
                        );
                      }
                      copy(true);
                    })
                  }
                >
                  {copied ? <Check /> : <Copy />}
                  {copied ? "Copied" : "Copy invite link"}
                </button>
              </>
            ) : (
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const i = await c.mutate("invite", { space_id: id });
                    copy(false);
                    expiry(i.expires_at!);
                    setLink(
                      location.origin +
                        location.pathname +
                        "#invite=" +
                        i.token,
                    );
                  })
                }
              >
                <UserPlus />
                Create invite link
              </button>
            ))}
          <ErrorLine error={error} />
        </div>
      </Drawer>
    );
  const create = panel.kind === "createSpace",
    join = panel.kind === "join";
  const title = create ? "New space" : join ? "Join space" : "Add link";
  return (
    <Drawer title={title} close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const d = new FormData(e.currentTarget);
          void run(async () => {
            if (join) {
              const invite = String(d.get("invite"))
                .trim()
                .split("#invite=")
                .pop();
              if (!invite || !/^[a-f0-9]{64}$/.test(invite))
                throw new Error("Enter the full invitation link or code.");
              const result = await c.mutate("join", { token: invite });
              c.visit("Spaces", result.space_id);
              c.notice("Space joined");
            } else if (create) {
              const result = await c.mutate("create_space", {
                name: d.get("name"),
                description: d.get("description"),
              });
              c.visit("Spaces", result.id);
              c.notice("Space created");
            } else {
              if (!URL.canParse(String(d.get("url"))))
                throw new Error("Enter a complete HTTP or HTTPS link.");
              const url = new URL(String(d.get("url")));
              if (
                !["https:", "http:"].includes(url.protocol) ||
                url.username ||
                url.password
              )
                throw new Error(
                  "Use an HTTP or HTTPS link without credentials.",
                );
              await c.mutate("resource", {
                title: d.get("title"),
                url: url.href,
                space_id: id,
              });
              close();
              c.notice("Link shared");
            }
          });
        }}
      >
        {join ? (
          <>
            <p>
              Joining shares your display name with members. Only accept
              invitations from people you trust.
            </p>
            <label>
              Invitation link or code
              <input
                data-focus
                name="invite"
                defaultValue={token}
                required
                maxLength={512}
                autoComplete="off"
              />
            </label>
          </>
        ) : create ? (
          <>
            <label>
              Space name
              <input data-focus name="name" maxLength={80} required />
            </label>
            <label>
              Description
              <textarea rows={3} name="description" maxLength={2000} />
            </label>
          </>
        ) : (
          <>
            <label>
              Link title
              <input data-focus name="title" required maxLength={160} />
            </label>
            <label>
              URL
              <input
                type="url"
                name="url"
                placeholder="https://"
                maxLength={2048}
                required
              />
            </label>
          </>
        )}
        <ErrorLine error={error} />
        <button className="primary" disabled={busy}>
          {create ? "Create space" : title}
        </button>
      </form>
    </Drawer>
  );
}
