// S3-005: permanently delete an analysis. The server removes its reviews, ingestion records
// and Q&A history too. Resolves when it is gone; throws DeleteError with a plain message.
export class DeleteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeleteError";
  }
}

export async function deleteTarget(id: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/backend/targets/${encodeURIComponent(id)}`, { method: "DELETE", cache: "no-store" });
  } catch {
    throw new DeleteError("Could not reach the server. Check your connection and try again.");
  }

  if (res.ok) return;
  if (res.status === 401) throw new DeleteError("Your session has expired. Please sign in again.");
  if (res.status === 403) throw new DeleteError("You don't have access to this target.");
  if (res.status === 404) throw new DeleteError("This target was not found. It may already have been deleted.");
  if (res.status >= 500) throw new DeleteError("Could not delete this analysis. Please try again.");
  throw new DeleteError("Could not delete this analysis. Please try again.");
}
