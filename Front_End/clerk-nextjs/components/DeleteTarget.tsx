"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { deleteTarget } from "@/lib/delete-service";
import { Button } from "./ui/Button";

// S3-005 DeleteTarget: "Delete analysis" first asks for confirmation. The warning says what is
// removed and that it cannot be undone. Only "Yes, delete permanently" sends the request.
export function DeleteTarget({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | undefined>();

  async function confirmDelete() {
    setDeleting(true);
    setError(undefined);
    try {
      await deleteTarget(id);
      router.push("/home"); // the analysis is gone, so go back to the list
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete this analysis. Please try again.");
      setDeleting(false);
    }
  }

  if (!confirming) {
    return (
      <Button
        type="button"
        variant="secondary"
        className="border-red-800 text-red-300 hover:bg-red-950/40"
        onClick={() => {
          setError(undefined);
          setConfirming(true);
        }}
        aria-label="Delete this analysis"
      >
        Delete analysis
      </Button>
    );
  }

  return (
    <div role="alertdialog" aria-labelledby="delete-title" className="space-y-3 rounded-xl border border-red-800 bg-red-950/30 p-4">
      <p id="delete-title" className="font-medium text-red-200 break-words">
        Delete &ldquo;{name}&rdquo; permanently?
      </p>
      <p className="text-sm text-zinc-300">
        This deletes the saved reviews, the ingestion history and the questions and answers for this analysis. This cannot be undone.
        Saved comparisons that include it are kept, but will show it as unavailable. Other analyses, including any copies, are not affected.
      </p>
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" className="bg-red-700 hover:bg-red-600" loading={deleting} onClick={confirmDelete}>
          Yes, delete permanently
        </Button>
        <Button type="button" variant="secondary" onClick={() => setConfirming(false)} disabled={deleting} autoFocus>
          Keep it
        </Button>
      </div>
    </div>
  );
}
