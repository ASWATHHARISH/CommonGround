import { checkRequest } from "../lib/proposals";
import { Attention, Assignee, ProposeChange, Timeline } from "./LivingPlans";
import { useState } from "react";
import {
  ArrowRight,
  CalendarDays,
  CalendarRange,
  Check,
  CheckCircle2,
  ChevronDown,
  Flag,
  ArrowDown,
  Layers3,
  ListChecks,
  LockKeyhole,
  MessageSquareQuote,
  Plus,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { Drawer, Empty, ErrorLine, useBusy } from "../components/ui";
import {
  lists,
  shortDate,
  stepsOf,
  type Context,
  type Task,
  type Step,
} from "../lib/model";

export function TaskRow({
  c,
  t,
  inSpace = false,
}: {
  c: Context;
  t: Task;
  inSpace?: boolean;
}) {
  const { busy, error, run } = useBusy();
  const space = c.db.spaces.find((s) => s.id === t.space_id),
    done = t.status === "completed",
    mine = c.user.id === t.assignee_id;
  const steps = stepsOf(c.db, t.id);
  return (
    <div className="task-wrap">
      <div className={"task-row" + (done ? " done" : "")}>
        {mine ? (
          <button
            disabled={busy}
            className="icon check"
            aria-label={(done ? "Reopen " : "Complete ") + t.title}
            role="checkbox"
            aria-checked={done}
            onClick={() =>
              run(async () => {
                await c.mutate("toggle_task", {
                  id: t.id,
                  version: t.version,
                  completed: !done,
                });
              })
            }
          >
            <span>{done && <Check />}</span>
          </button>
        ) : (
          <span className="task-owner icon" aria-hidden="true">
            {done ? <Check size={17} /> : <LockKeyhole size={16} />}
          </span>
        )}
        <button
          className="task-details"
          onClick={() => c.open({ kind: "task", task: t })}
        >
          <span className="task-body">
            <strong>{t.title}</strong>
            <span className="meta">
              {inSpace ? (
                <>
                  {c.name(t.assignee_id)}
                  {!mine && " · " + (done ? "Completed" : "Open")}
                </>
              ) : space ? (
                <>
                  <Layers3 />
                  {space.name}
                </>
              ) : (
                <>
                  <LockKeyhole />
                  Private
                </>
              )}
              {c.db.task_history.some(
                (h) => h.task_id === t.id && h.evidence_message_ids.length > 0,
              ) && (
                <>
                  <MessageSquareQuote />
                  From chat
                </>
              )}
              {steps.length > 0 && (
                <>
                  <ListChecks />
                  {steps.filter((s) => s.completed).length}/{steps.length}
                </>
              )}
            </span>
          </span>
          <span className="task-side">
            {t.priority !== "normal" &&
              (t.priority === "high" ? (
                <Flag
                  role="img"
                  aria-label="High priority"
                  className="amber"
                  size={16}
                />
              ) : (
                <ArrowDown
                  role="img"
                  aria-label="Low priority"
                  className="quiet"
                  size={16}
                />
              ))}
            {t.due_date && (
              <span className={!done && t.due_date < c.today ? "late" : ""}>
                <CalendarDays />
                {t.due_date === c.today ? "Today" : shortDate(t.due_date)}
              </span>
            )}
          </span>
        </button>
      </div>
      <ErrorLine error={error} />
    </div>
  );
}
export function Today({ c }: { c: Context }) {
  const [tab, setTab] = useState("Today"),
    [expanded, expand] = useState(false);
  const { overdue, due, upcoming, done, tasks, open } = lists(
    c.db,
    c.user.id,
    c.today,
    c.tz,
  );
  const greeting = Number(
    new Intl.DateTimeFormat("en", {
      timeZone: c.tz,
      hour: "numeric",
      hourCycle: "h23",
    }).format(new Date()),
  );
  const title =
    greeting < 12 ? "morning" : greeting < 17 ? "afternoon" : "evening";
  function group(label: string, items: Task[], late = false) {
    return (
      items.length > 0 && (
        <section className="group">
          <h2 className={late ? "late" : ""}>
            {label}
            <span className="count">{items.length}</span>
          </h2>
          <div className="card">
            {items.map((t) => (
              <TaskRow key={t.id} c={c} t={t} />
            ))}
          </div>
        </section>
      )
    );
  }
  const current =
    tab === "Upcoming"
      ? upcoming
      : tab === "Today"
        ? [...overdue, ...due]
        : tasks;
  return (
    <>
      <header className="page-head">
        <div>
          <div className="date">
            <Sun size={18} />
            {new Date().toLocaleDateString("en-US", {
              timeZone: c.tz,
              weekday: "long",
              month: "long",
              day: "numeric",
            })}
          </div>
          <h1>
            Good {title}, {c.name(c.user.id).split(/\s/)[0]}
          </h1>
        </div>
        <button className="primary" onClick={() => c.open({ kind: "task" })}>
          <Plus />
          Add task
        </button>
      </header>
      <div className="today-grid">
        <div className="agenda">
          <div className="tabs">
            {Object.entries({
              Today: due.length + overdue.length,
              Upcoming: upcoming.length,
              All: tasks.length,
            }).map(([item, n]) => (
              <button
                key={item}
                aria-pressed={tab === item}
                onClick={() => setTab(item)}
              >
                {item}
                <span>{n}</span>
              </button>
            ))}
          </div>
          {tab === "Today" ? (
            <>
              {group("Overdue", overdue, true)}
              {group("Due today", due)}
            </>
          ) : tab === "Upcoming" ? (
            group("Upcoming", upcoming)
          ) : (
            group("Open tasks", open)
          )}
          {!current.length && (
            <div className="card mt-6">
              <Empty
                icon={CheckCircle2}
                title={
                  !tasks.length
                    ? "Your first task starts here"
                    : tab === "Upcoming"
                      ? "No upcoming deadlines"
                      : "You’re all caught up"
                }
              >
                <p>
                  {!tasks.length
                    ? "Add a private task and choose when it’s due."
                    : tab === "Upcoming"
                      ? "Future tasks with a due date will appear here."
                      : "There’s nothing left on your list for today."}
                </p>
              </Empty>
            </div>
          )}
          {tab === "Today" && done.length > 0 && (
            <div className="completed">
              <button
                className="quiet"
                aria-expanded={expanded}
                onClick={() => expand(!expanded)}
              >
                <ChevronDown className={expanded ? "" : "-rotate-90"} />
                Completed today ({done.length})
              </button>
              {expanded && (
                <div className="card">
                  {done.map((t) => (
                    <TaskRow key={t.id} c={c} t={t} />
                  ))}
                </div>
              )}
            </div>
          )}
          {tab === "All" &&
            group(
              "Completed",
              tasks.filter((t) => t.status === "completed"),
            )}
        </div>
        {tab === "Today" && (
          <div className="rail stack">
            <Attention c={c} />
            {upcoming.length > 0 && (
              <section className="card deadlines">
                <h2>
                  <CalendarRange size={20} />
                  Coming up
                </h2>
                {upcoming.slice(0, 4).map((t) => (
                  <button
                    key={t.id}
                    onClick={() => c.open({ kind: "task", task: t })}
                  >
                    <span className="day">
                      {shortDate(t.due_date!).split(" ")[0]}
                      <b>{+t.due_date!.slice(-2)}</b>
                    </span>
                    <span>
                      <strong>{t.title}</strong>
                      <small>
                        {c.db.spaces.find((s) => s.id === t.space_id)?.name ||
                          "Private"}
                      </small>
                    </span>
                  </button>
                ))}
                <button className="text" onClick={() => setTab("Upcoming")}>
                  View upcoming <ArrowRight />
                </button>
              </section>
            )}
          </div>
        )}
      </div>
    </>
  );
}
export function TaskForm({
  c,
  task,
  space,
}: {
  c: Context;
  task?: Task;
  space?: string;
}) {
  const [steps, setSteps] = useState<Step[]>(() => stepsOf(c.db, task?.id)),
    [remove, confirm] = useState(false);
  const { busy, error, run } = useBusy();
  const close = () => c.open(null);
  const scope = space || task?.space_id;
  const current = task && c.db.tasks.find((t) => t.id === task.id);
  const outdated = !!task && current?.version !== task.version;
  const editable =
    !task || (!outdated && !task.archived_at && task.assignee_id === c.user.id);
  const [assignee, assign] = useState(task?.assignee_id || c.user.id);
  const propose = !!scope && !task && assignee !== c.user.id;
  const operation = scope ? "Archive" : "Delete";
  return (
    <Drawer title={task ? "Task details" : "Add task"} close={close}>
      {outdated && (
        <p role="alert" className="error">
          The task changed while you were viewing it. Close and reopen for the
          latest version.
        </p>
      )}
      {task?.archived_at && <p>Archived · Read only</p>}
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (!editable) return;
          const d = new FormData(e.currentTarget);
          void run(async () => {
            const title = String(d.get("title")).trim();
            if (!title) throw new Error("Enter a task title.");
            const subtasks = steps
              .map((s) => ({ ...s, title: s.title.trim() }))
              .filter((s) => !!s.title);
            if (propose) {
              const request = await c.mutate("propose", {
                kind: "new_task",
                space_id: scope,
                title,
                description: d.get("description"),
                due_date: d.get("due_date") || null,
                assignee_id: assignee,
                target_task_id: null,
                base_version: null,
              });
              checkRequest(request);
              c.open({ kind: "review", space: scope!, proposal: request.id });
              return;
            }
            await c.mutate(task ? "update_task" : "create_task", {
              title,
              description: d.get("description"),
              priority: d.get("priority"),
              due_date: d.get("due_date") || null,
              subtasks,
              ...(task
                ? { id: task.id, version: task.version }
                : { space_id: scope || null, assignee_id: c.user.id }),
            });
            close();
            const date = String(d.get("due_date") || "");
            const saved = task ? "Task saved" : "Task added";
            c.notice(
              scope
                ? saved
                : task?.status === "completed"
                  ? "Completed task saved"
                  : saved +
                    (date > c.today
                      ? " · Upcoming"
                      : date
                        ? " · Today"
                        : " · All tasks"),
            );
          });
        }}
      >
        <div className="meta">
          {scope ? (
            <>
              <Layers3 />
              {c.db.spaces.find((s) => s.id === scope)?.name}
            </>
          ) : (
            <>
              <LockKeyhole />
              Private
            </>
          )}
        </div>
        {scope &&
          (!task ? (
            <Assignee c={c} id={scope} value={assignee} change={assign} />
          ) : (
            <p>Assigned to {c.name(assignee)}</p>
          ))}
        {propose && (
          <small>
            {c.name(assignee)} must accept before this becomes a shared task.
            Priority and subtasks can be set after approval.
          </small>
        )}
        <label>
          Task title
          <input
            data-focus
            name="title"
            readOnly={!editable}
            defaultValue={task?.title}
            placeholder="What needs doing?"
            enterKeyHint="done"
            maxLength={160}
            required
          />
        </label>
        {(editable || task?.description) && (
          <label>
            Description
            <textarea
              name="description"
              readOnly={!editable}
              rows={3}
              defaultValue={task?.description}
              maxLength={2000}
            />
          </label>
        )}
        <div className="pair">
          <label>
            Due date
            <input
              type="date"
              name="due_date"
              min="0001-01-01"
              max="9999-12-31"
              disabled={!editable}
              defaultValue={task ? task.due_date || "" : c.today}
            />
          </label>
          {!propose && (
            <label>
              Priority
              <select
                name="priority"
                disabled={!editable}
                defaultValue={task?.priority || "normal"}
              >
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="low">Low</option>
              </select>
            </label>
          )}
        </div>
        {!propose && (editable || steps.length > 0) && (
          <section>
            <h3>Subtasks</h3>
            {steps.map((s, i) => (
              <div key={i} className="step">
                <label className="step-hit">
                  <input
                    type="checkbox"
                    aria-label={"Complete subtask " + (i + 1)}
                    checked={s.completed}
                    disabled={!editable}
                    onChange={() =>
                      setSteps(
                        steps.map((x, j) =>
                          j === i ? { ...x, completed: !s.completed } : x,
                        ),
                      )
                    }
                  />
                </label>
                <input
                  autoFocus={editable && !s.title}
                  aria-label={"Subtask " + (i + 1)}
                  maxLength={160}
                  value={s.title}
                  disabled={!editable}
                  onChange={(e) =>
                    setSteps(
                      steps.map((x, j) =>
                        j === i ? { ...x, title: e.target.value } : x,
                      ),
                    )
                  }
                />
                {editable && (
                  <button
                    type="button"
                    className="icon"
                    aria-label={"Remove subtask " + (i + 1)}
                    onClick={() => setSteps(steps.filter((_, j) => j !== i))}
                  >
                    <X />
                  </button>
                )}
              </div>
            ))}
            {editable && steps.length < 50 && (
              <button
                type="button"
                className="text"
                onClick={() =>
                  setSteps([...steps, { title: "", completed: false }])
                }
              >
                <Plus />
                Add subtask
              </button>
            )}
          </section>
        )}
        <ErrorLine error={error} />
        {editable && (
          <button disabled={busy} className="primary">
            {busy
              ? "Saving…"
              : propose
                ? "Request confirmation"
                : task
                  ? "Save changes"
                  : "Add task"}
          </button>
        )}
      </form>
      {task &&
        editable &&
        (remove ? (
          <div className="confirm">
            <p>
              {operation} this task
              {scope ? " and keep its history" : " permanently"}?
            </p>
            <button
              disabled={busy}
              className="danger"
              onClick={() =>
                run(async () => {
                  await c.mutate("delete_task", {
                    id: task.id,
                    version: task.version,
                  });
                  close();
                  c.notice(scope ? "Task archived" : "Task deleted");
                })
              }
            >
              Confirm {operation.toLowerCase()}
            </button>
            <button onClick={() => confirm(false)}>Cancel</button>
          </div>
        ) : (
          <button className="danger mt-4" onClick={() => confirm(true)}>
            <Trash2 />
            {operation} task
          </button>
        ))}
      {!outdated &&
        task?.space_id &&
        task.status === "open" &&
        !task.archived_at && <ProposeChange c={c} t={task} />}
      {task && <Timeline c={c} task={task} />}
    </Drawer>
  );
}
