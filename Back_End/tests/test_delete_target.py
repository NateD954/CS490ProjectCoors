"""S3-005: delete an owned analysis.

Rule under test: deletion is permanent and cascades. The analysis, its reviews, its ingestion
records and its Q&A history are removed. Saved comparisons are kept and show the deleted side
as unavailable. Other analyses (including a Save As copy or its original) are not touched.
"""
import copy

import pytest
from fastapi import HTTPException
from app import main
from test_save_as_target import FakeClient, addTarget, rows, target as rowOf


class Client(FakeClient):
    """The Save As fake plus the comparisons table (its target ids become NULL on delete)."""

    def __init__(self):
        super().__init__()
        self.tables["comparisons"] = []

    def table(self, name):
        query = super().table(name)
        original = query.execute

        def execute():
            before = [r["id"] for r in self.tables["analysis_targets"]]
            result = original()
            if query.deleting and name == "analysis_targets":
                gone = set(before) - {r["id"] for r in self.tables["analysis_targets"]}
                for c in self.tables["comparisons"]:
                    for side in ("target_a_id", "target_b_id"):
                        if c[side] in gone:
                            c[side] = None  # ON DELETE SET NULL
            return result

        query.execute = execute
        return query


@pytest.fixture
def db(monkeypatch):
    """user_A owns target-A and target-B (3 reviews each). user_B owns target-C."""
    fake = Client()
    addTarget(fake, "target-A", "user_A", "Downtown lunch")
    addTarget(fake, "target-B", "user_A", "Airport kiosk")
    addTarget(fake, "target-C", "user_B", "Elsewhere")
    fake.tables["comparisons"].append(
        {"id": "cmp-1", "owner_clerk_id": "user_A", "name": "A vs B", "target_a_id": "target-A", "target_b_id": "target-B"}
    )
    fake.writes.clear()
    monkeypatch.setattr(main, "supabaseClient", fake)
    return fake


def delete(targetId, user="user_A"):
    return main.deleteTargetEndpoint(targetId, user)


def ids(db):
    return [t["id"] for t in db.tables["analysis_targets"]]


# ---- the owner can delete -----------------------------------------------------------


def test_owner_can_delete_the_analysis(db):
    response = delete("target-A")

    assert response.status_code == 204
    assert "target-A" not in ids(db)


def test_deleted_analysis_no_longer_opens(db):
    delete("target-A")

    with pytest.raises(HTTPException) as error:
        main.getTarget("target-A", "user_A")

    assert error.value.status_code == 404


def test_deleted_analysis_is_not_in_the_owners_list(db):
    delete("target-A")

    listed = main.listTargets("user_A")

    assert [t["id"] for t in listed] == ["target-B"]


def test_deleted_analysis_reviews_cannot_be_read(db):
    delete("target-A")

    with pytest.raises(HTTPException) as error:
        main.getTargetReviews("target-A", "user_A", limit=None, offset=0)

    assert error.value.status_code == 404


def test_deleted_analysis_cannot_be_deleted_twice(db):
    delete("target-A")

    with pytest.raises(HTTPException) as error:
        delete("target-A")

    assert error.value.status_code == 404


def test_deleted_analysis_cannot_be_renamed_or_copied(db):
    delete("target-A")

    with pytest.raises(HTTPException) as renameError:
        main.renameTarget("target-A", main.TargetRenameRequest(name="New"), "user_A")
    with pytest.raises(HTTPException) as copyError:
        main.saveTargetAs("target-A", main.TargetSaveAsRequest(name="Copy"), "user_A")

    assert renameError.value.status_code == copyError.value.status_code == 404


# ---- what goes with it -----------------------------------------------------------------


def test_its_reviews_ingestion_records_and_qa_history_are_removed(db):
    delete("target-A")

    assert rows(db, "reviews", "target-A") == []
    assert rows(db, "ingestion_jobs", "target-A") == []
    assert rows(db, "qa_history", "target-A") == []


def test_a_saved_comparison_is_kept_and_shows_the_deleted_side_as_unavailable(db):
    delete("target-A")

    comparison = db.tables["comparisons"][0]
    assert comparison["id"] == "cmp-1"
    assert comparison["target_a_id"] is None
    assert comparison["target_b_id"] == "target-B"


# ---- nothing else is touched -----------------------------------------------------------


def test_other_analyses_are_untouched(db):
    others = copy.deepcopy({t: [r for r in db.tables[t] if r.get("analysis_target_id") != "target-A" and r.get("id") != "target-A"] for t in ("reviews", "ingestion_jobs", "qa_history")})
    userB = copy.deepcopy(rowOf(db, "target-C"))

    delete("target-A")

    assert rowOf(db, "target-B")["business_name"] == "Airport kiosk"
    assert rowOf(db, "target-C") == userB
    for table, expected in others.items():
        assert db.tables[table] == expected


def test_deleting_the_copy_leaves_the_original_whole(db):
    copied = main.saveTargetAs("target-A", main.TargetSaveAsRequest(name="Copy"), "user_A")

    delete(copied["id"])

    assert "target-A" in ids(db)
    assert len(rows(db, "reviews", "target-A")) == 3
    assert len(rows(db, "ingestion_jobs", "target-A")) == 1
    assert len(rows(db, "qa_history", "target-A")) == 1
    assert main.getTarget("target-A", "user_A")["review_summary"]["review_count"] == 3


def test_deleting_the_original_leaves_the_copy_whole(db):
    copied = main.saveTargetAs("target-A", main.TargetSaveAsRequest(name="Copy"), "user_A")

    delete("target-A")

    reopened = main.getTarget(copied["id"], "user_A")
    assert reopened["business_name"] == "Copy"
    assert reopened["review_summary"]["review_count"] == 3
    assert len(rows(db, "reviews", copied["id"])) == 3


# ---- only the owner -------------------------------------------------------------------


def test_another_user_cannot_delete_the_analysis(db):
    before = copy.deepcopy(db.tables)

    with pytest.raises(HTTPException) as error:
        delete("target-C", user="user_A")

    assert error.value.status_code == 403
    assert db.tables == before
    assert db.writes == []


def test_a_missing_analysis_is_a_404_and_nothing_is_deleted(db):
    before = copy.deepcopy(db.tables)

    with pytest.raises(HTTPException) as error:
        delete("nope")

    assert error.value.status_code == 404
    assert db.tables == before


def test_the_owner_is_part_of_the_delete_itself(db):
    """Even if the ownership check were skipped, a delete for someone else's analysis removes nothing."""
    from app import target_delete

    assert target_delete.deleteTarget(db, "target-C", "user_A") is False
    assert "target-C" in ids(db)


# ---- a failure is reported without details ----------------------------------------------


def test_a_database_failure_gives_a_plain_message_and_keeps_the_analysis(db, monkeypatch):
    def boom(*_, **__):
        raise RuntimeError("secret connection string")

    monkeypatch.setattr(main, "deleteTarget", boom)

    with pytest.raises(HTTPException) as error:
        delete("target-A")

    assert error.value.status_code == 503
    assert error.value.detail == "Could not delete this analysis. Please try again."
    assert "target-A" in ids(db)


# ---- through the real HTTP route ---------------------------------------------------------


def test_the_delete_route_answers_204_with_no_body(db):
    from fastapi.testclient import TestClient

    main.app.dependency_overrides[main.getCurrentUserId] = lambda: "user_A"
    try:
        response = TestClient(main.app).delete("/api/targets/target-A")
        gone = TestClient(main.app).get("/api/targets/target-A")
    finally:
        main.app.dependency_overrides.clear()

    assert response.status_code == 204 and response.content == b""
    assert gone.status_code == 404
