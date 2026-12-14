export type User = { id: string; email: string };
export type Profile = { id: string; display_name: string };
export type Space = {
  id: string;
  name: string;
  description: string;
  created_at: string;
  created_by: string;
};
export type Member = {
  space_id: string;
  user_id: string;
  role: "owner" | "member";
};
export type Chat = {
  position: number;
  id: string;
  space_id: string;
  sender_id: string;
  body: string;
  created_at: string;
  client_message_id: string;
};
export type Resource = {
  id: string;
  space_id: string;
  title: string;
  url: string;
  created_at: string;
  created_by: string;
};
export type Step = { title: string; completed: boolean };
export type Task = {
  id: string;
  space_id: string | null;
  assignee_id: string;
  title: string;
  description: string;
  priority: "low" | "normal" | "high";
  status: "open" | "completed";
  due_date: string | null;
  completed_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
};
export type Snapshot = Task & { subtasks?: Step[] };
export type History = {
  id: string;
  task_id: string;
  actor_id: string;
  suggestion_id: string | null;
  before_state: Snapshot | null;
  after_state: Snapshot;
  evidence_message_ids: string[];
  changed_at: string;
};
export type Proposal = {
  id: string;
  space_id: string;
  kind: "new_task" | "change_task" | "clarification";
  target_task_id: string | null;
  requested_by: string;
  required_approvers: string[];
  origin: "manual" | "message";
  base_version: number | null;
  edited_by: string | null;
  after_dismissal: boolean;
  original_payload: Proposal["proposed_payload"] | null;
  proposed_payload: {
    title: string;
    description: string;
    assignee_id: string | null;
    due_date: string | null;
    changed_fields: string[];
    rationale?: string;
    ambiguity?: string;
  };
  evidence_message_ids: string[];
  status: "draft" | "pending" | "approved" | "rejected" | "dismissed" | "stale";
  created_at: string;
  updated_at: string;
  approved_task_id: string | null;
};
export type Data = {
  profiles: Profile[];
  settings: { id: string; timezone: string }[];
  spaces: Space[];
  space_members: Member[];
  messages: Chat[];
  resources: Resource[];
  tasks: Task[];
  subtasks: (Step & { task_id: string; position: number })[];
  task_history: History[];
  ai_suggestions: Proposal[];
  suggestion_approvals: {
    suggestion_id: string;
    user_id: string;
    decision: string;
  }[];
};
export type Panel =
  | { kind: "profile" | "search" | "createSpace" | "join" }
  | { kind: "task"; task?: Task; space?: string }
  | { kind: "review"; space: string; proposal?: string }
  | { kind: "members" | "link"; space: string };
export type Mutation = (
  action: string,
  data: Record<string, unknown>,
) => Promise<{
  id?: string;
  space_id?: string;
  token?: string;
  expires_at?: string;
  status?: string;
  duplicate?: boolean;
}>;
export type Context = {
  user: User;
  db: Data;
  tz: string;
  today: string;
  name: (id: string) => string;
  mutate: Mutation;
  open: (p: Panel | null) => void;
  visit: (
    page: "Spaces" | "Chats" | "Today",
    space?: string,
    evidence?: string,
  ) => void;
  notice: (text: string) => void;
  refresh: () => Promise<void>;
};
export const calendar = (timeZone: string, when = new Date()) =>
  when.toLocaleDateString("sv-SE", { timeZone });
export const shortDate = (s: string, weekday = false) =>
  new Date(s + "T12:00:00Z").toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    weekday: weekday ? "short" : undefined,
    ...(s.slice(0, 4) !== String(new Date().getFullYear())
      ? { year: "numeric" }
      : {}),
  });
export const timestamp = (s: string, timeZone: string) =>
  new Date(s).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
export function lists(db: Data, user: string, today: string, tz: string) {
  const tasks = db.tasks
    .filter((t) => t.assignee_id === user && !t.archived_at)
    .sort(
      (a, b) =>
        (a.due_date || "z").localeCompare(b.due_date || "z") ||
        b.created_at.localeCompare(a.created_at),
    );
  const open = tasks.filter((t) => t.status === "open");
  const done = tasks.filter(
    (t) => t.completed_at && calendar(tz, new Date(t.completed_at)) === today,
  );
  const overdue = open.filter((t) => t.due_date && t.due_date < today);
  const due = open.filter((t) => t.due_date === today);
  const upcoming = open.filter((t) => t.due_date && t.due_date > today);
  return { overdue, due, done, upcoming, tasks, open };
}
export const stepsOf = (db: Data, id?: string) =>
  db.subtasks
    .filter((s) => s.task_id === id)
    .sort((a, b) => a.position - b.position)
    .map(({ title, completed }) => ({ title, completed }));
