import { ReviewAction } from "./LivingPlans";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ArrowLeft, Layers3, MessagesSquare, Search, Send } from "lucide-react";
import { Avatar, Empty, ErrorLine } from "../components/ui";
import { ChatDrafts } from "../lib/chatDrafts";
import { timestamp, type Context, type Space } from "../lib/model";
import { members, people } from "./Spaces";

export function useChatDrafts(spaces?: Space[]) {
  const [drafts] = useState(() => new ChatDrafts());
  useLayoutEffect(() => drafts.retain(spaces ?? []), [drafts, spaces]);
  useLayoutEffect(() => () => drafts.retain([]), [drafts]);
  return drafts;
}

type EvidenceJump = { id: string };

function Thread({
  c,
  space,
  evidence,
  drafts,
}: {
  c: Context;
  space: Space;
  evidence?: EvidenceJump;
  drafts: ChatDrafts;
}) {
  const messages = c.db.messages
    .filter((m) => m.space_id === space.id)
    .sort((a, b) => a.position - b.position);
  const thread = useRef<HTMLDivElement>(null),
    near = useRef(true);
  const last = messages.at(-1)?.id;
  useLayoutEffect(() => {
    const box = thread.current!;
    if (near.current) box.scrollTop = box.scrollHeight;
  }, [last]);
  // On mobile, the default thread initially has no height behind the list.
  useLayoutEffect(() => {
    const box = thread.current!;
    const resize = new ResizeObserver(() => {
      if (near.current && box.clientHeight) box.scrollTop = box.scrollHeight;
    });
    resize.observe(box);
    return () => resize.disconnect();
  }, []);
  // Run after the drawer has restored focus. Every jump has a new identity,
  // so following the same quote twice still scrolls and focuses it.
  useEffect(() => {
    if (evidence) {
      const m = document.getElementById(evidence.id);
      if (m && thread.current) {
        const box = thread.current;
        box.scrollTop +=
          m.getBoundingClientRect().top -
          box.getBoundingClientRect().top -
          (box.clientHeight - m.offsetHeight) / 2;
        m.focus({ preventScroll: true });
        near.current = false;
      }
    }
  }, [evidence]);
  function scrollToLatest() {
    near.current = true;
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }
  return (
    <section className="thread">
      <div className="thread-head">
        <button
          className="icon back"
          aria-label="Back to conversations"
          onClick={() => c.visit("Chats")}
        >
          <ArrowLeft />
        </button>
        <div>
          <h2>{space.name}</h2>
          <small>{people(members(c, space.id).length)}</small>
        </div>
        <button className="text" onClick={() => c.visit("Spaces", space.id)}>
          <Layers3 />
          Plan
        </button>
      </div>
      <ReviewAction c={c} id={space.id} />
      <div
        className="messages"
        ref={thread}
        role="log"
        aria-label={space.name + " messages"}
        tabIndex={0}
        onScroll={(e) => {
          const b = e.currentTarget;
          near.current = b.scrollHeight - b.scrollTop - b.clientHeight < 60;
        }}
      >
        {!messages.length ? (
          <Empty icon={MessagesSquare} title="Start the conversation">
            <p>Messages are visible to everyone in this space.</p>
          </Empty>
        ) : (
          messages.map((m) => (
            <article
              key={m.id}
              id={m.id}
              tabIndex={-1}
              className={evidence?.id === m.id ? "source" : ""}
            >
              <Avatar name={c.name(m.sender_id)} />
              <div>
                <div className="by">
                  <strong>{c.name(m.sender_id)}</strong>
                  <small>{timestamp(m.created_at, c.tz)}</small>
                </div>
                <p>{m.body}</p>
              </div>
            </article>
          ))
        )}
      </div>
      <Composer c={c} space={space} drafts={drafts} onSent={scrollToLatest} />
    </section>
  );
}

// Only the composer needs to render for each keystroke, even in a long thread.
function Composer({
  c,
  space,
  drafts,
  onSent,
}: {
  c: Context;
  space: Space;
  drafts: ChatDrafts;
  onSent: () => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const { busy, error, body } = useSyncExternalStore(drafts.subscribe, () =>
    drafts.get(space.id),
  );
  async function send() {
    if (!(await drafts.send(space.id, c.mutate))) return;
    onSent();
    if (input.current?.closest(".compose")?.contains(document.activeElement))
      input.current.focus();
  }
  return (
    <div className="compose" aria-busy={busy}>
      <ErrorLine error={error} />
      {error && (
        <button className="text" disabled={busy} onClick={send}>
          Retry send
        </button>
      )}
      <div>
        <textarea
          aria-label="Message"
          placeholder={"Message " + space.name}
          rows={2}
          ref={input}
          maxLength={4000}
          readOnly={busy}
          value={body}
          onChange={(e) => drafts.edit(space.id, e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button
          className="primary icon"
          aria-label="Send message"
          onClick={send}
          disabled={!body.trim() || busy}
        >
          <Send />
        </button>
      </div>
    </div>
  );
}

export function Chats({
  c,
  space,
  evidence,
  drafts,
}: {
  c: Context;
  space?: Space;
  evidence?: EvidenceJump;
  drafts: ChatDrafts;
}) {
  const [q, set] = useState("");
  const recent = new Map<string, (typeof c.db.messages)[number]>();
  for (const m of c.db.messages)
    if ((recent.get(m.space_id)?.position || 0) < m.position)
      recent.set(m.space_id, m);
  const last = (s: Space) => recent.get(s.id);
  const conversations = c.db.spaces
    .filter((s) => s.name.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) =>
      (last(b)?.created_at || b.created_at).localeCompare(
        last(a)?.created_at || a.created_at,
      ),
    );
  // Do not switch an open composer when another group receives a message.
  const [initial, setInitial] = useState<string | undefined>(
    space?.id || conversations[0]?.id,
  );
  const current =
    space || conversations.find((s) => s.id === initial) || conversations[0];
  useLayoutEffect(() => {
    if (space) setInitial(space.id);
  }, [space]);
  return (
    <div className={"chats " + (space ? "selected" : "")}>
      <header className="page-head">
        <h1>Chats</h1>
      </header>
      {!c.db.spaces.length ? (
        <div className="card">
          <Empty
            icon={MessagesSquare}
            title="Your conversations start in Spaces"
          >
            <p>Each shared space has a group chat.</p>
            <button className="text" onClick={() => c.visit("Spaces")}>
              Go to Spaces
            </button>
          </Empty>
        </div>
      ) : (
        <div className="chat-grid card">
          <section className="conversation-list">
            <div className="filter">
              <Search size={17} />
              <input
                placeholder="Find a conversation"
                aria-label="Search conversations"
                type="search"
                value={q}
                onChange={(e) => set(e.target.value)}
              />
            </div>
            {!conversations.length && (
              <p className="p-4" role="status">
                No conversations found.
              </p>
            )}
            {conversations.map((s) => (
              <button
                key={s.id}
                aria-pressed={current === s}
                onClick={() => c.visit("Chats", s.id)}
              >
                <Avatar name={s.name} />
                <span>
                  <strong className="ellipsis">{s.name}</strong>
                  <small className="ellipsis">
                    {last(s)?.body || "No messages yet"}
                  </small>
                </span>
              </button>
            ))}
          </section>
          {current && (
            <Thread
              key={current.id}
              c={c}
              space={current}
              evidence={evidence}
              drafts={drafts}
            />
          )}
        </div>
      )}
    </div>
  );
}
