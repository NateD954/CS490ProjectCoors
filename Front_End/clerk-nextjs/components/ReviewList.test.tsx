// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { formatDate } from "@/lib/format";
import { countReviews, listReviews } from "@/lib/targets-service";
import { ReviewList, describeFilters } from "./ReviewList";

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  loading: vi.fn(() => "toast-1"),
  dismiss: vi.fn(),
}));

vi.mock("./ui/Toast", () => ({ useToast: () => toast }));
vi.mock("@/lib/targets-service", () => ({ listReviews: vi.fn(), countReviews: vi.fn() }));

const listReviewsMock = vi.mocked(listReviews);
const countReviewsMock = vi.mocked(countReviews);

const DATE = "2026-10-31T12:00:00Z";
const first = { id: "r1", rating: 5, text: "Great food", date: DATE };
const second = { id: "r2", rating: 3, text: "Friendly staff", date: null };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ReviewList", () => {
  it("shows a loading message, then the reviews with their rating and date", async () => {
    listReviewsMock.mockResolvedValue({ reviews: [first, second], hasMore: false });

    render(<ReviewList targetId="t1" />);

    expect(screen.getByText(/Loading reviews/)).toBeTruthy();
    expect(await screen.findByText("Great food")).toBeTruthy();
    expect(screen.getByText("Friendly staff")).toBeTruthy();
    expect(screen.getByRole("img", { name: "5 out of 5 stars" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "3 out of 5 stars" })).toBeTruthy();
    expect(screen.getByText(formatDate(DATE))).toBeTruthy();
    expect(screen.queryByRole("button", { name: "See more reviews" })).toBeNull();
    expect(listReviewsMock).toHaveBeenCalledWith("t1", 0, undefined, {});
  });

  it("tells the user when there are no reviews yet", async () => {
    listReviewsMock.mockResolvedValue({ reviews: [], hasMore: false });

    render(<ReviewList targetId="t1" />);

    expect(await screen.findByText("No reviews yet. Start ingestion to collect them.")).toBeTruthy();
  });

  it("shows an error message when the reviews cannot be loaded", async () => {
    listReviewsMock.mockRejectedValue(new Error("boom"));

    render(<ReviewList targetId="t1" />);

    expect(await screen.findByText("Could not load the reviews. Refresh the page to try again.")).toBeTruthy();
  });

  it("loads the next page when See more reviews is clicked", async () => {
    listReviewsMock
      .mockResolvedValueOnce({ reviews: [first], hasMore: true })
      .mockResolvedValueOnce({ reviews: [second], hasMore: false });

    render(<ReviewList targetId="t1" />);
    fireEvent.click(await screen.findByRole("button", { name: "See more reviews" }));

    expect(await screen.findByText("Friendly staff")).toBeTruthy();
    expect(listReviewsMock).toHaveBeenLastCalledWith("t1", 1, undefined, {});
    expect(screen.getByText("Great food")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "See more reviews" })).toBeNull());
  });

  it("keeps the reviews already shown and reports an error when the next page fails", async () => {
    listReviewsMock
      .mockResolvedValueOnce({ reviews: [first], hasMore: true })
      .mockRejectedValueOnce(new Error("boom"));

    render(<ReviewList targetId="t1" />);
    fireEvent.click(await screen.findByRole("button", { name: "See more reviews" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Could not load more reviews. Please try again.")
    );
    expect(screen.getByText("Great food")).toBeTruthy();
  });
});

// ---- S3-016: filters ----------------------------------------------------------

const five = { id: "r5", rating: 5, text: "Five star review", date: DATE };
const one = { id: "r1", rating: 1, text: "One star review", date: DATE };

async function openFilters() {
  fireEvent.click(await screen.findByRole("button", { name: /Filter reviews|Edit filters/ }));
}

function choose(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe("ReviewList filters", () => {
  it("does not offer filters when there are no reviews to filter", async () => {
    listReviewsMock.mockResolvedValue({ reviews: [], hasMore: false });

    render(<ReviewList targetId="t1" />);

    await screen.findByText("No reviews yet. Start ingestion to collect them.");
    expect(screen.queryByRole("button", { name: "Filter reviews" })).toBeNull();
  });

  it("changes nothing while filters are pending, then applies them and shows the matching count", async () => {
    listReviewsMock.mockResolvedValueOnce({ reviews: [five, one], hasMore: false });
    render(<ReviewList targetId="t1" />);
    await openFilters();

    choose("Minimum rating", "4");
    choose("Maximum rating", "5");
    choose("Start date", "2026-01-01");
    choose("End date", "2026-12-31");

    // Still the unfiltered list, and nothing new was requested.
    expect(screen.getByText("One star review")).toBeTruthy();
    expect(listReviewsMock).toHaveBeenCalledTimes(1);
    expect(countReviewsMock).not.toHaveBeenCalled();

    listReviewsMock.mockResolvedValueOnce({ reviews: [five], hasMore: false });
    countReviewsMock.mockResolvedValueOnce(1);
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));

    const applied = { minRating: 4, maxRating: 5, startDate: "2026-01-01", endDate: "2026-12-31" };
    await waitFor(() => expect(screen.queryByText("One star review")).toBeNull());
    expect(await screen.findByText("Five star review")).toBeTruthy();
    expect(listReviewsMock).toHaveBeenLastCalledWith("t1", 0, undefined, applied);
    expect(countReviewsMock).toHaveBeenCalledWith("t1", applied);

    const status = screen.getByRole("status").textContent ?? "";
    expect(status).toContain("Filters applied:");
    expect(status).toContain("Rating: 4 to 5 stars");
    expect(status).toContain("1 matching review");
    expect(screen.queryByRole("form", { name: "Review filters" })).toBeNull(); // the form closed
  });

  it("cancels pending changes without changing the results or the applied filters", async () => {
    listReviewsMock.mockResolvedValue({ reviews: [five], hasMore: false });
    countReviewsMock.mockResolvedValue(1);
    render(<ReviewList targetId="t1" />);
    await openFilters();
    choose("Minimum rating", "5");
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("1 matching review"));
    const requests = listReviewsMock.mock.calls.length;

    await openFilters();
    choose("Minimum rating", "1");
    choose("End date", "2026-02-02");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(listReviewsMock).toHaveBeenCalledTimes(requests);
    expect(screen.getByRole("status").textContent).toContain("Rating: 5 stars or above");
    expect(screen.getByText("Five star review")).toBeTruthy();

    // Reopening shows the applied filters again, not the cancelled choices.
    await openFilters();
    expect((screen.getByLabelText("Minimum rating") as HTMLSelectElement).value).toBe("5");
    expect((screen.getByLabelText("End date") as HTMLInputElement).value).toBe("");
  });

  it("clears the filters and returns to the complete list", async () => {
    listReviewsMock.mockResolvedValueOnce({ reviews: [five, one], hasMore: false });
    render(<ReviewList targetId="t1" />);
    await openFilters();
    choose("Maximum rating", "2");
    listReviewsMock.mockResolvedValueOnce({ reviews: [one], hasMore: false });
    countReviewsMock.mockResolvedValueOnce(1);
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    expect((await screen.findByRole("status")).textContent).toContain("Rating: 2 stars or below");
    await waitFor(() => expect(screen.queryByText("Five star review")).toBeNull());

    listReviewsMock.mockResolvedValueOnce({ reviews: [five, one], hasMore: false });
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));

    expect(await screen.findByText("Five star review")).toBeTruthy();
    expect(listReviewsMock).toHaveBeenLastCalledWith("t1", 0, undefined, {});
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    expect(countReviewsMock).toHaveBeenCalledTimes(1); // no count is needed without filters
  });

  it("says that no reviews match the filters, not that ingestion is needed", async () => {
    listReviewsMock.mockResolvedValueOnce({ reviews: [five], hasMore: false });
    render(<ReviewList targetId="t1" />);
    await openFilters();
    choose("Maximum rating", "1");
    listReviewsMock.mockResolvedValueOnce({ reviews: [], hasMore: false });
    countReviewsMock.mockResolvedValueOnce(0);
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));

    expect(await screen.findByText(/No reviews match the selected filters\./)).toBeTruthy();
    expect(screen.queryByText(/Start ingestion/)).toBeNull();
    expect(screen.queryByText(/Could not load/)).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("0 matching reviews");
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit filters" })).toBeTruthy();
  });

  it("loads further pages of the filtered results", async () => {
    listReviewsMock.mockResolvedValueOnce({ reviews: [one], hasMore: false });
    render(<ReviewList targetId="t1" />);
    await openFilters();
    choose("Minimum rating", "5");
    listReviewsMock.mockResolvedValueOnce({ reviews: [five], hasMore: true });
    countReviewsMock.mockResolvedValueOnce(2);
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));

    listReviewsMock.mockResolvedValueOnce({ reviews: [{ ...five, id: "r6", text: "Another five" }], hasMore: false });
    fireEvent.click(await screen.findByRole("button", { name: "See more reviews" }));

    expect(await screen.findByText("Another five")).toBeTruthy();
    expect(listReviewsMock).toHaveBeenLastCalledWith("t1", 1, undefined, { minRating: 5 });
  });

  it("does not apply a range whose ends are the wrong way round", async () => {
    listReviewsMock.mockResolvedValue({ reviews: [five], hasMore: false });
    render(<ReviewList targetId="t1" />);
    await openFilters();

    choose("Minimum rating", "4");
    choose("Maximum rating", "2");

    expect(screen.getByRole("alert").textContent).toBe("The minimum rating cannot be higher than the maximum rating.");
    expect((screen.getByRole("button", { name: "Apply filters" }) as HTMLButtonElement).disabled).toBe(true);

    choose("Maximum rating", "");
    choose("Start date", "2026-05-02");
    choose("End date", "2026-05-01");

    expect(screen.getByRole("alert").textContent).toBe("The start date cannot be after the end date.");
    expect(listReviewsMock).toHaveBeenCalledTimes(1);
  });

  it("describes each kind of active filter", () => {
    expect(describeFilters({})).toEqual([]);
    expect(describeFilters({ minRating: 4 })).toEqual(["Rating: 4 stars or above"]);
    expect(describeFilters({ maxRating: 2 })).toEqual(["Rating: 2 stars or below"]);
    expect(describeFilters({ minRating: 3, maxRating: 3 })).toEqual(["Rating: 3 stars only"]);
    expect(describeFilters({ minRating: 1, maxRating: 2, startDate: "2026-01-01" })).toEqual([
      "Rating: 1 to 2 stars",
      `Date: from ${formatDate("2026-01-01T00:00:00")}`,
    ]);
    expect(describeFilters({ endDate: "2026-01-31" })).toEqual([`Date: up to ${formatDate("2026-01-31T00:00:00")}`]);
    expect(describeFilters({ startDate: "2026-01-01", endDate: "2026-01-31" })).toEqual([
      `Date: ${formatDate("2026-01-01T00:00:00")} to ${formatDate("2026-01-31T00:00:00")}`,
    ]);
  });
});
