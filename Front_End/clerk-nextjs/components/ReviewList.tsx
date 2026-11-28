"use client";
import { useEffect, useState } from "react";
import type { Review, ReviewFilters } from "@/lib/types";
import { formatDate } from "@/lib/format";
import { countReviews, listReviews } from "@/lib/targets-service";
import { Card } from "./ui/Card";
import { Button } from "./ui/Button";
import { Spinner } from "./ui/Spinner";
import { TextField } from "./ui/TextField";
import { useToast } from "./ui/Toast";

type LoadState = "loading" | "ready" | "error";

export function Stars({ rating }: { rating: number }) {
  return (
    <span className="text-amber-400" role="img" aria-label={`${rating} out of 5 stars`}>
      {"★".repeat(rating)}
      <span className="text-zinc-600">{"☆".repeat(5 - rating)}</span>
    </span>
  );
}

// ----- Filters (S3-016) ------------------------------------------------------

// What the filter form holds while the user is still choosing. "" means "no limit".
type PendingFilters = { minRating: string; maxRating: string; startDate: string; endDate: string };

const toPending = (f: ReviewFilters): PendingFilters => ({
  minRating: f.minRating ? String(f.minRating) : "",
  maxRating: f.maxRating ? String(f.maxRating) : "",
  startDate: f.startDate ?? "",
  endDate: f.endDate ?? "",
});

const toFilters = (p: PendingFilters): ReviewFilters => ({
  ...(p.minRating && { minRating: Number(p.minRating) }),
  ...(p.maxRating && { maxRating: Number(p.maxRating) }),
  ...(p.startDate && { startDate: p.startDate }),
  ...(p.endDate && { endDate: p.endDate }),
});

function pendingError(p: PendingFilters): string {
  if (p.minRating && p.maxRating && Number(p.minRating) > Number(p.maxRating)) {
    return "The minimum rating cannot be higher than the maximum rating.";
  }
  if (p.startDate && p.endDate && p.startDate > p.endDate) return "The start date cannot be after the end date.";
  return "";
}

const day = (value: string) => formatDate(`${value}T00:00:00`);

// The active filters in words, for example ["Rating: 4 to 5 stars", "Date: from 1/1/2026"].
export function describeFilters(f: ReviewFilters): string[] {
  const parts: string[] = [];
  if (f.minRating && f.maxRating) {
    parts.push(f.minRating === f.maxRating ? `Rating: ${f.minRating} stars only` : `Rating: ${f.minRating} to ${f.maxRating} stars`);
  } else if (f.minRating) parts.push(`Rating: ${f.minRating} stars or above`);
  else if (f.maxRating) parts.push(`Rating: ${f.maxRating} stars or below`);

  if (f.startDate && f.endDate) parts.push(`Date: ${day(f.startDate)} to ${day(f.endDate)}`);
  else if (f.startDate) parts.push(`Date: from ${day(f.startDate)}`);
  else if (f.endDate) parts.push(`Date: up to ${day(f.endDate)}`);
  return parts;
}

function RatingSelect({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium text-zinc-200">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-4 text-base text-zinc-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-400"
      >
        <option value="">Any</option>
        {[1, 2, 3, 4, 5].map((n) => (
          <option key={n} value={n}>
            {n} {n === 1 ? "star" : "stars"}
          </option>
        ))}
      </select>
    </div>
  );
}

// Shows a target's stored reviews 5 at a time. "See more" only appears when more exist.
// The parent gives this component a new `key` to make it reload (for example after ingestion).
// S3-016: the list can be narrowed by rating and date. Filters only change what is requested
// and shown here; nothing stored is changed, and they reset when the list reloads.
export function ReviewList({ targetId }: { targetId: string }) {
  const toast = useToast();
  const [reviews, setReviews] = useState<Review[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [state, setState] = useState<LoadState>("loading");
  const [loadingMore, setLoadingMore] = useState(false);

  const [filters, setFilters] = useState<ReviewFilters>({}); // the applied filters
  const [pending, setPending] = useState<PendingFilters | null>(null); // the open form, or null when closed
  const [matching, setMatching] = useState<number | null>(null);
  const active = describeFilters(filters);
  const filtered = active.length > 0;

  useEffect(() => {
    let cancelled = false;
    const isFiltered = Object.keys(filters).length > 0;
    Promise.all([
      listReviews(targetId, 0, undefined, filters),
      // The total is already shown in the summary above, so only a filtered count is fetched.
      isFiltered ? countReviews(targetId, filters) : null,
    ])
      .then(([page, count]) => {
        if (cancelled) return;
        setReviews(page.reviews);
        setHasMore(page.hasMore);
        setMatching(count);
        setState("ready");
      })
      .catch(() => {
        if (!cancelled) setState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [targetId, filters]);

  async function showMore() {
    setLoadingMore(true);
    try {
      const page = await listReviews(targetId, reviews.length, undefined, filters);
      setReviews((prev) => [...prev, ...page.reviews]);
      setHasMore(page.hasMore);
    } catch {
      toast.error("Could not load more reviews. Please try again.");
    } finally {
      setLoadingMore(false);
    }
  }

  function applyFilters(next: ReviewFilters) {
    setPending(null);
    setState("loading");
    setFilters(next);
  }

  const error = pending ? pendingError(pending) : "";
  const change = (field: keyof PendingFilters) => (value: string) =>
    setPending((p) => (p ? { ...p, [field]: value } : p));

  // Filters are offered once there are reviews to filter, and stay visible while any are applied.
  const filterBar = (filtered || reviews.length > 0) && (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        {!pending && (
          <Button variant="secondary" onClick={() => setPending(toPending(filters))}>
            {filtered ? "Edit filters" : "Filter reviews"}
          </Button>
        )}
        {filtered && (
          <>
            <Button variant="secondary" onClick={() => applyFilters({})}>
              Clear filters
            </Button>
            <p role="status" className="text-sm text-violet-300">
              <span className="font-medium">Filters applied:</span> {active.join(" · ")}
              {state === "ready" && matching !== null && (
                <>
                  {" "}
                  — {matching} matching {matching === 1 ? "review" : "reviews"}
                </>
              )}
            </p>
          </>
        )}
      </div>

      {pending && (
        <Card>
          <form
            aria-label="Review filters"
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!error) applyFilters(toFilters(pending));
            }}
          >
            <p className="text-sm text-zinc-400">
              Choose the filters, then select Apply. The list does not change until you apply them.
            </p>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <RatingSelect id="filter-min-rating" label="Minimum rating" value={pending.minRating} onChange={change("minRating")} />
              <RatingSelect id="filter-max-rating" label="Maximum rating" value={pending.maxRating} onChange={change("maxRating")} />
              <TextField id="filter-start-date" label="Start date" type="date" value={pending.startDate} onChange={(e) => change("startDate")(e.target.value)} />
              <TextField id="filter-end-date" label="End date" type="date" value={pending.endDate} onChange={(e) => change("endDate")(e.target.value)} />
            </div>
            <p className="text-sm text-zinc-400">
              Both ends of a range are included. Reviews without a date are left out when a date is set.
            </p>
            {error && (
              <p role="alert" className="text-sm text-red-400">
                {error}
              </p>
            )}
            <div className="flex flex-wrap gap-3">
              <Button type="submit" disabled={!!error}>
                Apply filters
              </Button>
              <Button type="button" variant="secondary" onClick={() => setPending(null)}>
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  );

  let body;
  if (state === "loading") {
    body = (
      <Card className="flex items-center gap-3 text-zinc-400">
        <Spinner /> Loading reviews…
      </Card>
    );
  } else if (state === "error") {
    body = (
      <Card>
        <p className="text-red-400">Could not load the reviews. Refresh the page to try again.</p>
      </Card>
    );
  } else if (reviews.length === 0) {
    body = (
      <Card>
        <p className="text-zinc-400">
          {filtered
            ? "No reviews match the selected filters. Change or clear the filters to see more reviews."
            : "No reviews yet. Start ingestion to collect them."}
        </p>
      </Card>
    );
  } else {
    body = (
      <>
        <ul className="space-y-3">
          {reviews.map((r) => (
            <li key={r.id}>
              <Card>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Stars rating={r.rating} />
                  {r.date && <span className="text-sm text-zinc-400">{formatDate(r.date)}</span>}
                </div>
                <p className="mt-2 text-zinc-200">{r.text}</p>
              </Card>
            </li>
          ))}
        </ul>

        {hasMore && (
          <div className="flex justify-center">
            <Button variant="secondary" onClick={showMore} loading={loadingMore}>
              See more reviews
            </Button>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="space-y-4">
      {filterBar}
      {body}
    </div>
  );
}
