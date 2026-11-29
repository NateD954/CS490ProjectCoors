// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { deleteTarget, DeleteError } from "@/lib/delete-service";
import { DeleteTarget } from "./DeleteTarget";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/delete-service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/delete-service")>()),
  deleteTarget: vi.fn(),
}));

const deleteMock = vi.mocked(deleteTarget);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function askToDelete() {
  render(<DeleteTarget id="t1" name="Downtown lunch" />);
  fireEvent.click(screen.getByRole("button", { name: "Delete this analysis" }));
}

// S3-005: the delete button and its confirmation.
describe("DeleteTarget", () => {
  it("shows only a Delete button at first and sends nothing", () => {
    render(<DeleteTarget id="t1" name="Downtown lunch" />);

    expect(screen.getByRole("button", { name: "Delete this analysis" })).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("asks for confirmation and names the analysis, without deleting yet", () => {
    askToDelete();

    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText(/Delete .Downtown lunch. permanently\?/)).toBeTruthy();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("says what is removed, that it cannot be undone, and what is kept", () => {
    askToDelete();

    expect(screen.getByText(/saved reviews, the ingestion history and the questions and answers/)).toBeTruthy();
    expect(screen.getByText(/cannot be undone/)).toBeTruthy();
    expect(screen.getByText(/Saved comparisons that include it are kept/)).toBeTruthy();
  });

  it("Keep it closes the warning and deletes nothing", () => {
    askToDelete();

    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(deleteMock).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("deletes only after the confirming click, then goes back to the list", async () => {
    deleteMock.mockResolvedValue(undefined);
    askToDelete();

    fireEvent.click(screen.getByRole("button", { name: "Yes, delete permanently" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/home"));
    expect(deleteMock).toHaveBeenCalledTimes(1);
    expect(deleteMock).toHaveBeenCalledWith("t1");
  });

  it("stays on the page and shows the problem when deleting fails", async () => {
    deleteMock.mockRejectedValue(new DeleteError("Could not delete this analysis. Please try again."));
    askToDelete();

    fireEvent.click(screen.getByRole("button", { name: "Yes, delete permanently" }));

    expect((await screen.findByRole("alert")).textContent).toBe("Could not delete this analysis. Please try again.");
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Yes, delete permanently" })).toBeTruthy(); // can try again
  });

  it("lets the user try again after a failure", async () => {
    deleteMock.mockRejectedValueOnce(new DeleteError("Could not reach the server. Check your connection and try again."));
    deleteMock.mockResolvedValueOnce(undefined);
    askToDelete();

    fireEvent.click(screen.getByRole("button", { name: "Yes, delete permanently" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete permanently" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/home"));
  });

  it("clears an old error when the warning is opened again", async () => {
    deleteMock.mockRejectedValue(new DeleteError("Could not delete this analysis. Please try again."));
    askToDelete();
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete permanently" }));
    await screen.findByRole("alert");

    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete this analysis" }));

    expect(screen.queryByRole("alert")).toBeNull();
  });
});
