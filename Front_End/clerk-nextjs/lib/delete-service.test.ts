import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteTarget, DeleteError } from "./delete-service";

const fetchMock = vi.fn();

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function reply(status: number) {
  fetchMock.mockResolvedValue({ ok: status >= 200 && status < 300, status, json: async () => ({ detail: "internal details that must not be shown" }) });
  vi.stubGlobal("fetch", fetchMock);
}

async function messageOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(DeleteError);
    return (err as Error).message;
  }
  throw new Error("expected deleteTarget to fail");
}

// S3-005: deleting sends one DELETE for this analysis and reports problems in plain words.
describe("deleteTarget", () => {
  it("sends a DELETE to the analysis's address and resolves on 204", async () => {
    reply(204);

    await expect(deleteTarget("t1")).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/backend/targets/t1");
    expect(init.method).toBe("DELETE");
    expect(init.body).toBeUndefined();
  });

  it("encodes the id in the address", async () => {
    reply(204);

    await deleteTarget("a/b");

    expect(fetchMock.mock.calls[0][0]).toBe("/api/backend/targets/a%2Fb");
  });

  it.each([
    [401, "Your session has expired. Please sign in again."],
    [403, "You don't have access to this target."],
    [404, "This target was not found. It may already have been deleted."],
    [503, "Could not delete this analysis. Please try again."],
    [418, "Could not delete this analysis. Please try again."],
  ])("explains a %i reply in plain words", async (status, message) => {
    reply(status);

    expect(await messageOf(deleteTarget("t1"))).toBe(message);
  });

  it("explains a lost connection", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchMock);

    expect(await messageOf(deleteTarget("t1"))).toBe("Could not reach the server. Check your connection and try again.");
  });
});
