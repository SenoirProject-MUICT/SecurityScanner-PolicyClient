"""Per-user What's new and preference storage against the real schema and row level security."""


def test_a_preference_follows_only_its_owner_and_survives_a_new_sign_in(person, db):
    first, second = person("Prefowner"), person("Prefbystander")

    assert first.get("/me/preferences").json() == {
        "checksLabel": "pipeline",
        "language": "en",
        "effectiveLanguage": "en",
    }
    assert first.put("/me/preferences", json={"checksLabel": "checks"}).status_code == 200
    assert first.get("/me/preferences").json() == {
        "checksLabel": "checks",
        "language": "en",
        "effectiveLanguage": "en",
    }
    assert second.get("/me/preferences").json() == {
        "checksLabel": "pipeline",
        "language": "en",
        "effectiveLanguage": "en",
    }
    assert db.select("profiles", id=first.id)[0]["checks_label"] == "checks"
    second_rows = db.select("profiles", id=second.id)
    assert len(second_rows) == 1
    assert second_rows[0]["checks_label"] == "pipeline"
    assert second_rows[0]["language"] == "en"
    assert second_rows[0]["whats_new_read_version"] is None


def test_the_database_refuses_bad_values_and_direct_writes(person, db):
    owner, other = person("Readowner"), person("Readbystander")
    assert owner.put("/me/preferences", json={"checksLabel": "pipeline"}).status_code == 200

    # A signed-in person cannot write the columns through the REST API, for themselves or others.
    for target in (owner, other):
        assert (
            owner.rest.update(
                "profiles", {"whats_new_read_version": "9.9.9"}, id=target.id
            ).status_code
            == 403
        )
        assert owner.rest.update("profiles", {"language": "th"}, id=target.id).status_code == 403
    # Even the service role cannot store a malformed version, unknown label, or invalid language.
    assert (
        db.update("profiles", {"whats_new_read_version": "latest"}, id=owner.id).status_code == 400
    )
    assert db.update("profiles", {"checks_label": "other"}, id=owner.id).status_code == 400
    assert db.update("profiles", {"language": "fr"}, id=owner.id).status_code == 400


def test_whats_new_needs_sign_in_and_no_workspace(api, person):
    assert api.get("/api/v1/me/whats-new").status_code == 401
    user = person("Newsreader")
    response = user.get("/me/whats-new")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["unread"] is None and body["lastReadVersion"] is None
    assert user.put("/me/whats-new", json={"version": "not-a-version"}).status_code == 422
    # Nothing is installed from a release source in tests, so no version can be marked read.
    assert user.put("/me/whats-new", json={"version": "1.0.0"}).status_code == 422
