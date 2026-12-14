import type { Mutation } from "./model";

type Draft = Readonly<{
  body: string;
  busy: boolean;
  error: string;
  retryId?: string;
}>;
const empty: Draft = { body: "", busy: false, error: "" };

// Owned by a single signed-in workspace, never persisted or sent to the server
// until the author sends. A thread can unmount while a send is still in flight.
export class ChatDrafts {
  private readonly drafts = new Map<string, Draft>();
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get(space: string): Draft {
    return this.drafts.get(space) ?? empty;
  }

  private update(space: string, draft: Draft) {
    if (draft.body) this.drafts.set(space, draft);
    else this.drafts.delete(space);
    for (const listener of this.listeners) listener();
  }

  retain(spaces: readonly { id: string }[]) {
    const allowed = new Set(spaces.map((s) => s.id));
    for (const id of this.drafts.keys()) {
      if (!allowed.has(id)) this.update(id, empty);
    }
  }

  edit(space: string, body: string) {
    const current = this.get(space);
    if (!current.busy && current.body !== body)
      this.update(space, { ...empty, body });
  }

  async send(space: string, mutate: Mutation) {
    const draft = this.get(space);
    if (draft.busy || !draft.body.trim()) return false;
    const pending = {
      ...draft,
      busy: true,
      error: "",
      retryId: draft.retryId ?? crypto.randomUUID(),
    };
    this.update(space, pending);
    try {
      await mutate("send", {
        space_id: space,
        client_message_id: pending.retryId,
        body: pending.body.trim(),
      });
      // An old membership's result must never erase a new membership's draft.
      if (this.get(space) !== pending) return false;
      this.update(space, empty);
      return true;
    } catch {
      if (this.get(space) === pending)
        this.update(space, {
          ...pending,
          busy: false,
          error: "Couldn’t confirm delivery. Your message is still here.",
        });
      return false;
    }
  }
}
