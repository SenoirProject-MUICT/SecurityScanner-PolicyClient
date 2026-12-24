from datetime import UTC, datetime

from policydesk_api.integrations.github_scans import GitHubScans

SINCE = datetime(2026, 12, 23, 2, tzinfo=UTC)
RECENT, OLD = "2026-12-23T03:00:00Z", "2026-12-01T00:00:00Z"


def _lookup(open_pulls, closed_pulls):
    """GitHub's list, paged: closed pull requests arrive newest update first."""
    client = GitHubScans.__new__(GitHubScans)
    asked = []

    def serve(_path, params):
        asked.append(params)
        pulls = open_pulls if params["state"] == "open" else closed_pulls
        start = (params["page"] - 1) * params["per_page"]
        return pulls[start : start + params["per_page"]]

    client._json = serve
    return client.pull_requests_for_branch("octo", "develop", SINCE), asked


def _pulls(start, count, updated):
    return [{"number": number, "updated_at": updated} for number in range(start, start + count)]


def test_a_branch_with_a_long_history_is_read_only_back_to_the_given_time():
    found, asked = _lookup(_pulls(1000, 1, OLD), _pulls(1, 450, OLD))
    assert [pull["number"] for pull in found] == [1000]
    assert [(query["state"], query["page"]) for query in asked] == [("open", 1), ("closed", 1)]
    assert (asked[1]["sort"], asked[1]["direction"], asked[1]["head"]) == (
        "updated",
        "desc",
        "octo:develop",
    )


def test_every_recently_updated_pull_request_is_read_however_many():
    found, _ = _lookup(_pulls(1000, 120, OLD), _pulls(1, 450, RECENT) + _pulls(500, 5, OLD))
    assert len(found) == 120 + 450


def test_a_pull_request_without_an_update_time_does_not_end_the_search():
    found, _ = _lookup([], [{"number": 1}, *_pulls(2, 1, RECENT)])
    assert [pull["number"] for pull in found] == [1, 2]
