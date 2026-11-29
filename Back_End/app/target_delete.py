"""Delete an analysis (S3-005).

Strategy: permanent (hard) deletion with cascade. One rule, stated to the user before they confirm.

  Deleted with the analysis    its reviews, its ingestion records, its Q&A history
  Kept, but changed            saved comparisons that include it are kept; the deleted side
                               shows as "unavailable" (comparisons.target_*_id is set to NULL
                               by the database, ON DELETE SET NULL)
  Never touched                every other analysis, including a Save As copy or the original
                               it was copied from (they share no rows)

Only the owner can delete. The owner id comes from the verified token and is part of the
delete itself, so a request for someone else's analysis removes nothing.
"""


def deleteTarget(client, targetId, ownerClerkId):
    """Delete one analysis and everything stored under it. Returns True if a row was removed."""
    # Q&A history first. The reviews and ingestion records go with the analysis (ON DELETE CASCADE).
    client.table("qa_history").delete().eq("analysis_target_id", targetId).execute()
    res = (
        client.table("analysis_targets")
        .delete()
        .eq("id", targetId)
        .eq("owner_clerk_id", ownerClerkId)
        .execute()
    )
    return bool(res.data)
