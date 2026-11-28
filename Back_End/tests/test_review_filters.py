"""S3-016: rating and date filters on the active target's stored reviews.

The numbered tests match the nine checks listed in the ticket. No real database is used.
"""

from copy import deepcopy
from datetime import datetime
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app import main

OWNER = "user_A"


def comparable(column, value):
    return datetime.fromisoformat(value.replace("Z", "+00:00")) if column == "reviewed_at" else value


class Query:
    def __init__(self, rows):
        self.rows = rows
        self.filters = []
        self.window = None

    def select(self, *_, **__):
        return self

    def order(self, *_, **__):
        return self

    def eq(self, column, value):
        self.filters.append(lambda r: r.get(column) == value)
        return self

    def compare(self, column, value, keep):
        # Like SQL: a NULL never passes a comparison.
        bound = comparable(column, value)
        self.filters.append(lambda r: r.get(column) is not None and keep(comparable(column, r[column]), bound))
        return self

    def gte(self, column, value):
        return self.compare(column, value, lambda a, b: a >= b)

    def lte(self, column, value):
        return self.compare(column, value, lambda a, b: a <= b)

    def range(self, start, end):
        self.window = (start, end)
        return self

    def execute(self):
        matching = [dict(r) for r in self.rows if all(f(r) for f in self.filters)]
        matching.sort(key=lambda r: r.get("reviewed_at") or "", reverse=True)
        page = matching[self.window[0]:self.window[1] + 1] if self.window else matching
        return SimpleNamespace(data=page, count=len(matching))


class Database:
    def __init__(self):
        self.tables = {"analysis_targets": [], "reviews": [], "ingestion_jobs": [], "qa_history": []}

    def table(self, name):
        return Query(self.tables[name])


class Filters:
    def __init__(self, monkeypatch):
        self.db = Database()
        monkeypatch.setattr(main, "supabaseClient", self.db)
        self.client = TestClient(main.app)
        self.as_user(OWNER)

    def as_user(self, userId):
        main.app.dependency_overrides[main.getCurrentUserId] = lambda: userId

    def add_target(self, targetId, owner=OWNER):
        self.db.tables["analysis_targets"].append({"id": targetId, "owner_clerk_id": owner, "business_name": targetId})
        return targetId

    def add_review(self, targetId, name, rating, day=None):
        self.db.tables["reviews"].append({
            "id": name, "analysis_target_id": targetId, "rating": rating, "review_text": name,
            "reviewed_at": f"2026-03-{day:02d}T12:00:00+00:00" if day else None,
        })

    def get(self, targetId, path="", **params):
        return self.client.get(f"/api/targets/{targetId}/reviews{path}", params=params)

    def ids(self, targetId, **params):
        response = self.get(targetId, **params)
        assert response.status_code == 200, response.text
        listed = sorted(r["id"] for r in response.json())
        counted = self.get(targetId, "/count", **params)
        assert counted.status_code == 200, counted.text
        assert counted.json() == {"count": len(listed)}  # the count always agrees with the list
        return listed


@pytest.fixture
def app(monkeypatch):
    yield Filters(monkeypatch)
    main.app.dependency_overrides.clear()


@pytest.fixture
def cafe(app):
    """One review per star rating on March 1 to 5, plus a five-star review with no date."""
    target = app.add_target("cafe")
    for stars in range(1, 6):
        app.add_review(target, f"star{stars}", stars, day=stars)
    app.add_review(target, "undated", 5)
    return target


def day(number, time="00:00:00"):
    return f"2026-03-{number:02d}T{time}Z"


def test_1_minimum_rating(app, cafe):
    assert app.ids(cafe, minRating=4) == ["star4", "star5", "undated"]


def test_2_maximum_rating(app, cafe):
    assert app.ids(cafe, maxRating=2) == ["star1", "star2"]


def test_3_minimum_and_maximum_rating_form_an_inclusive_range(app, cafe):
    assert app.ids(cafe, minRating=2, maxRating=4) == ["star2", "star3", "star4"]
    assert app.ids(cafe, minRating=3, maxRating=3) == ["star3"]


def test_4_date_range_is_inclusive_and_leaves_out_reviews_without_a_date(app, cafe):
    # The reviews sit at 12:00 exactly; a bound equal to that instant still includes them.
    assert app.ids(cafe, startDate=day(2, "12:00:00"), endDate=day(4, "12:00:00")) == ["star2", "star3", "star4"]
    assert app.ids(cafe, startDate=day(4)) == ["star4", "star5"]
    assert app.ids(cafe, endDate=day(2, "23:59:59")) == ["star1", "star2"]
    assert "undated" not in app.ids(cafe, startDate=day(1))


def test_5_rating_and_date_filters_combine_with_and(app, cafe):
    assert app.ids(cafe, minRating=3, startDate=day(1), endDate=day(4, "23:59:59")) == ["star3", "star4"]
    assert app.ids(cafe, minRating=2, maxRating=5, startDate=day(5)) == ["star5"]


def test_6_without_filters_the_complete_dataset_is_returned(app, cafe):
    app.ids(cafe, minRating=5)  # applying a filter first leaves nothing behind
    assert app.ids(cafe) == ["star1", "star2", "star3", "star4", "star5", "undated"]


def test_7_no_matching_reviews_gives_an_empty_list_not_an_error(app, cafe):
    assert app.ids(cafe, maxRating=1, startDate=day(3)) == []


def test_8_filtered_results_stay_inside_the_active_target(app, cafe):
    bakery = app.add_target("bakery")
    app.add_review(bakery, "bakery-five", 5, day=5)

    assert app.ids(cafe, minRating=5) == ["star5", "undated"]
    assert app.ids(bakery, minRating=5) == ["bakery-five"]


def test_9_another_user_cannot_filter_or_count_the_reviews(app, cafe):
    app.as_user("user_B")

    for path in ("", "/count"):
        response = app.get(cafe, path, minRating=1)
        assert response.status_code == 403
        assert "star" not in response.text


def test_paging_works_on_the_filtered_results(app, cafe):
    pages = [app.get(cafe, minRating=2, maxRating=4, limit=2, offset=offset).json() for offset in (0, 2)]

    assert [[r["id"] for r in page] for page in pages] == [["star4", "star3"], ["star2"]]


def test_filtering_does_not_change_any_stored_data(app, cafe):
    before = deepcopy(app.db.tables)

    app.ids(cafe, minRating=4, startDate=day(1), endDate=day(5))

    assert app.db.tables == before


@pytest.mark.parametrize("params", [
    {"minRating": 4, "maxRating": 2},
    {"startDate": day(5), "endDate": day(1)},
    {"minRating": 0},
    {"maxRating": 6},
    {"startDate": "not-a-date"},
])
def test_impossible_filters_are_refused(app, cafe, params):
    assert app.get(cafe, **params).status_code == 422
    assert app.get(cafe, "/count", **params).status_code == 422
