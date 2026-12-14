import type { Mutation } from "./model";

// Preserve the user's form on duplicate. A closed request is never a new invitation.
export function checkRequest(request: Awaited<ReturnType<Mutation>>) {
  if (!request.duplicate) return;
  const status = request.status;
  const reason =
    status === "pending"
      ? "This request is already awaiting approval."
      : status === "stale"
        ? "This request is out of date. Reopen the task to check the latest version."
        : status === "dismissed" ||
            status === "rejected" ||
            status === "approved"
          ? "This exact request was already " +
            status +
            ". Check Review history or change the proposal."
          : "This request already exists.";
  throw new Error(reason + " No new request was sent.");
}

export function analysisSummary(result: {
  saved: number;
  skipped: number;
  duplicates: number;
  dismissed?: number;
}) {
  const { saved, skipped, duplicates, dismissed = 0 } = result;
  return [
    saved
      ? saved + " new suggestion" + (saved === 1 ? "" : "s") + "."
      : "No new suggestions.",
    dismissed ? dismissed + " previously dismissed. Nothing was reopened." : "",
    duplicates > dismissed ? duplicates - dismissed + " already reviewed." : "",
    skipped ? skipped + " skipped after validation." : "",
  ]
    .filter(Boolean)
    .join(" ");
}
