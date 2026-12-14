import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  CalendarCheck2,
  MessagesSquare,
  Layers3,
  Search,
  ChevronsUpDown,
  X,
  type LucideIcon,
} from "lucide-react";
export type Page = "Today" | "Chats" | "Spaces";
const destinations = [
  ["Today", CalendarCheck2],
  ["Chats", MessagesSquare],
  ["Spaces", Layers3],
] as const;
export function Brand() {
  return (
    <div className="brand">
      <img width="34" height="30" alt="" src="/rings.svg" />
      CommonGround
    </div>
  );
}
function initials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => Array.from(part)[0])
    .join("")
    .toUpperCase();
}
export function Avatar({ name }: { name: string }) {
  return (
    <span className="avatar" aria-hidden>
      {initials(name)}
    </span>
  );
}
export function Shell({
  page,
  name,
  go,
  profile,
  search,
  children,
  local,
}: {
  page: Page;
  name: string;
  go: (p: Page) => void;
  profile: () => void;
  search: () => void;
  children: ReactNode;
  local: boolean;
}) {
  const shortcut =
    typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad/.test(navigator.platform)
      ? "⌘ K"
      : "Ctrl K";
  const searches = (
    <button
      aria-keyshortcuts="Control+K Meta+K"
      aria-label={"Search " + shortcut}
      className="quiet search"
      onClick={search}
    >
      <Search />
      <span>Search </span>
      <kbd aria-hidden="true">{shortcut}</kbd>
    </button>
  );
  const user = (
    <button
      className="profile"
      onClick={profile}
      aria-label={"Profile and settings · " + initials(name) + " " + name}
    >
      <Avatar name={name} />
      <span className="ellipsis"> {name}</span>
      <ChevronsUpDown size={16} />
    </button>
  );
  return (
    <div className="layout">
      <aside>
        <Brand />
        {(!local || import.meta.env.MODE === "fictional") && (
          <small className="demo-label">Demo</small>
        )}
        <nav aria-label="Primary">
          {destinations.map(([item, Icon]) => (
            <button
              key={item}
              aria-current={item === page ? "page" : undefined}
              onClick={() => go(item)}
            >
              <Icon />
              {item}
            </button>
          ))}
        </nav>
        <footer>
          {searches}
          {!local && <div className="local">Demonstration environment</div>}
          {local && (
            <div className="local">
              {import.meta.env.MODE === "fictional"
                ? "Fictional demo"
                : "Local workspace"}
            </div>
          )}
          {user}
        </footer>
      </aside>
      <main>{children}</main>
    </div>
  );
}
export function Empty({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <Icon size={28} />
      <h2>{title}</h2>
      {children}
    </div>
  );
}
export const SyncWarning = createContext<ReactNode>(null);
export function Drawer({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const warning = useContext(SyncWarning);
  useEffect(() => {
    const d = ref.current!;
    const opener = document.activeElement as HTMLElement | null;
    d.showModal();
    (d.querySelector("[data-focus]") as HTMLElement | null)?.focus();
    return () => {
      d.close();
      opener?.focus();
    };
  }, []);
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (
          e.target === ref.current &&
          e.clientX < ref.current.getBoundingClientRect().left
        )
          close();
      }}
    >
      <div className="drawer-head">
        <h2>{title}</h2>
        <button aria-label="Close" className="icon" onClick={close}>
          <X />
        </button>
      </div>
      <div className="drawer-body">
        {warning}
        {children}
      </div>
    </dialog>
  );
}
export function ErrorLine({ error }: { error: string }) {
  return error ? (
    <p className="error" role="alert">
      {error}
    </p>
  ) : null;
}
export const message = (e: unknown) =>
  e instanceof Error ? e.message : "Something went wrong. Please try again.";
export function useBusy() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const lock = useRef(false);
  async function run(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run, setError };
}
