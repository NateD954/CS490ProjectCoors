// ---------------------------------------------------------------------------
// SERVICE BOUNDARY for AnalysisTarget, connected to the FastAPI backend
// (Back_End/app/main.py) through the pass-through route at
// app/api/backend/[...path]/route.ts.
// ---------------------------------------------------------------------------
import { PLATFORM_LABELS, TEAM_PLATFORM } from "./config";
import type { AnalysisTarget, IngestionStatus, NewTargetInput, Review, ReviewFilters } from "./types";
import { hasErrors, validateTargetInput, type FieldErrors } from "./validation";

const BASE = "/api/backend";

export class TargetValidationError extends Error {
  fieldErrors: FieldErrors;
  constructor(fieldErrors: FieldErrors) {
    super("Some fields are invalid.");
    this.name = "TargetValidationError";
    this.fieldErrors = fieldErrors;
  }
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

// ----- HTTP helpers --------------------------------------------------------

async function toError(res: Response): Promise<Error> {
  let detail: unknown;
  try {
    detail = (await res.json()).detail;
  } catch {
    detail = undefined;
  }

  // FastAPI/Pydantic validation failures: [{ loc: ["body", "name"], msg: "..." }]
  if (res.status === 422 && Array.isArray(detail)) {
    const fieldErrors: FieldErrors = {};
    for (const d of detail as { loc?: unknown[]; msg?: string }[]) {
      const field = d?.loc?.[1];
      if (field === "name" || field === "sourceUrl") fieldErrors[field] = d.msg ?? "Invalid value.";
    }
    if (hasErrors(fieldErrors)) return new TargetValidationError(fieldErrors);
  }
  if (res.status === 401) return new ApiError(401, "Your session has expired. Please sign in again.");
  if (res.status === 403) return new ApiError(403, "You don't have access to this target.");
  if (res.status >= 500 && res.status !== 502) return new ApiError(res.status, "The server ran into a problem. Please try again.");
  return new ApiError(res.status, typeof detail === "string" ? detail : "Something went wrong. Please try again.");
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...init?.headers },
      cache: "no-store",
    });
  } catch {
    throw new Error("Could not reach the server. Check your connection and try again.");
  }
  if (!res.ok) throw await toError(res);
  return (res.status === 204 ? null : await res.json()) as T;
}

// ----- Mapping from backend rows to the UI shape ---------------------------

type TargetRow = {
  id: string;
  business_name?: string; // column name in Database/schema.sql
  name?: string; // column name main.py writes today
  platform?: string;
  source_url?: string;
  created_at?: string;
  ingestion_status?: IngestionStatus; // latest ingestion job, added by the backend
  ingestion_error?: string | null;
  ingestion_skipped?: number | null;
  review_summary?: { review_count: number; average_rating: number | null };
  current_ingestion_id?: string | null;
  current_ingestion_at?: string | null;
};

function toTarget(row: TargetRow): AnalysisTarget {
  return {
    id: row.id,
    name: row.business_name ?? row.name ?? "Untitled target",
    platform: PLATFORM_LABELS[row.platform ?? ""] ?? row.platform ?? TEAM_PLATFORM.label,
    sourceUrl: row.source_url ?? "",
    createdAt: row.created_at ?? new Date().toISOString(),
    ingestionStatus: row.ingestion_status ?? "not_started",
    ingestionMessage: row.ingestion_error ?? undefined,
    skippedReviews: row.ingestion_skipped ?? undefined,
    currentIngestionId: row.current_ingestion_id ?? undefined,
    currentIngestionAt: row.current_ingestion_at ?? undefined,
    reviewSummary: row.review_summary && {
      count: row.review_summary.review_count,
      averageRating: row.review_summary.average_rating,
    },
  };
}

// ----- Stopgap for the missing "list my targets" endpoint ------------------
// Remember the ids of targets created in this browser and load each one through
// GET /api/targets/{id}, which the backend restricts to the owner. Delete this
// section once GET /api/targets exists.
const KEY = "reviewlens:target-ids";

function rememberedIds(): string[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
}

function remember(id: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify([id, ...rememberedIds().filter((x) => x !== id)].slice(0, 20)));
  } catch {
    // storage unavailable: the list just won't remember this one
  }
}

// ----- Public API used by the UI -------------------------------------------

export async function getTarget(id: string): Promise<AnalysisTarget | null> {
  try {
    return toTarget(await request<TargetRow>(`/targets/${encodeURIComponent(id)}`));
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.status === 403)) return null;
    throw err;
  }
}

export async function listTargets(): Promise<AnalysisTarget[]> {
  try {
    const rows = await request<TargetRow[]>("/targets");
    return rows.map(toTarget).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    // 404/405 means the backend has no list endpoint yet: use the stopgap.
    if (!(err instanceof ApiError && (err.status === 404 || err.status === 405))) throw err;
  }
  const found = await Promise.all(rememberedIds().map((id) => getTarget(id).catch(() => null)));
  return found.filter((t): t is AnalysisTarget => t !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function createTarget(input: NewTargetInput): Promise<AnalysisTarget> {
  const errors = validateTargetInput(input);
  if (hasErrors(errors)) throw new TargetValidationError(errors);

  const row = await request<TargetRow>("/targets", {
    method: "POST",
    body: JSON.stringify({
      name: input.name.trim(),
      platform: TEAM_PLATFORM.id, // "GOOGLE_MAPS"; the database only allows this value
      sourceUrl: input.sourceUrl.trim(),
    }),
  });
  remember(row.id);
  return toTarget(row);
}

export async function startIngestion(id: string): Promise<AnalysisTarget> {
  try {
    await request(`/targets/${encodeURIComponent(id)}/ingest`, { method: "POST" });
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.status === 405)) {
      throw new Error("Ingestion isn't available yet: the backend doesn't have an ingest endpoint.");
    }
    throw err;
  }
  const target = await getTarget(id);
  if (!target) throw new Error("This target no longer exists.");
  return target;
}

// ----- Reviews for the workspace (paged) -----------------------------------

export const REVIEWS_PAGE_SIZE = 5;

type ReviewRow = { id: string; rating: number; review_text: string | null; reviewed_at: string | null };

// Loads one page of stored reviews, newest first. It asks for one extra row so it can
// tell whether another page exists without a second request.
export async function listReviews(
  targetId: string,
  offset: number,
  limit: number = REVIEWS_PAGE_SIZE,
  filters: ReviewFilters = {}
): Promise<{ reviews: Review[]; hasMore: boolean }> {
  const rows = await request<ReviewRow[]>(
    `/targets/${encodeURIComponent(targetId)}/reviews?limit=${limit + 1}&offset=${offset}${filterQuery(filters, "&")}`
  );
  return {
    reviews: rows.slice(0, limit).map((r) => ({
      id: r.id,
      rating: r.rating,
      text: r.review_text ?? "",
      date: r.reviewed_at,
    })),
    hasMore: rows.length > limit,
  };
}

// ----- Review filters (S3-016) ----------------------------------------------

// The filters as query text. A chosen day covers that whole day in the user's time zone,
// the same zone the review dates are shown in, so the list and the filter agree.
function filterQuery(filters: ReviewFilters, prefix: string): string {
  const params = new URLSearchParams();
  if (filters.minRating) params.set("minRating", String(filters.minRating));
  if (filters.maxRating) params.set("maxRating", String(filters.maxRating));
  if (filters.startDate) params.set("startDate", new Date(`${filters.startDate}T00:00:00`).toISOString());
  if (filters.endDate) params.set("endDate", new Date(`${filters.endDate}T23:59:59.999`).toISOString());
  const text = params.toString();
  return text ? prefix + text : "";
}

// How many of the target's stored reviews match the filters.
export async function countReviews(targetId: string, filters: ReviewFilters = {}): Promise<number> {
  const result = await request<{ count: number }>(
    `/targets/${encodeURIComponent(targetId)}/reviews/count${filterQuery(filters, "?")}`
  );
  return result.count;
}

// ----- Export the stored reviews as a CSV file -----------------------------

export function csvFileName(name: string, date: Date = new Date()): string {
    const slug = slugify(name);
    return `reviewlens-${slug}-reviews-${date.toISOString().slice(0, 10)}.csv`;
}

// ----- Export the saved analysis as a Markdown file ------------------------

// "Café Mint — Plaza" becomes "cafe-mint-plaza", so file names stay readable outside ReviewLens.
function slugify(name: string): string {
    return (
        name
            .normalize("NFKD")
            .replace(/[̀-ͯ]/g, "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "") || "target"
    );
}

export function markdownFileName(name: string, date: Date = new Date()): string {
    const slug = slugify(name);
    return `reviewlens-${slug}-analysis-${date.toISOString().slice(0, 10)}.md`;
}

// Downloads the target's details, ingestion summary and Q&A history as a Markdown file.
// The backend builds it from the saved data on each request, so it is always current.
export async function downloadAnalysisMarkdown(target: Pick<AnalysisTarget, "id" | "name">): Promise<void> {
    let res: Response;
    try {
        res = await fetch(`${BASE}/targets/${encodeURIComponent(target.id)}/export/markdown`, { cache: "no-store" });
    } catch {
        throw new Error("Could not reach the server. Check your connection and try again.");
    }
    if (!res.ok) throw await toError(res);

    const url = URL.createObjectURL(await res.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = markdownFileName(target.name);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}

// ----- Export the stored reviews as a CSV file -----------------------------

// Downloads every stored review of a target as a CSV file. The backend builds the file
// from the persisted reviews on each request, so it is always current.
export async function downloadReviewsCsv(target: Pick<AnalysisTarget, "id" | "name">): Promise<void> {
    let res: Response;
    try {
        res = await fetch(`${BASE}/targets/${encodeURIComponent(target.id)}/reviews/export`, { cache: "no-store" });
    } catch {
        throw new Error("Could not reach the server. Check your connection and try again.");
    }
    if (!res.ok) throw await toError(res);

    const url = URL.createObjectURL(await res.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = csvFileName(target.name);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}