"""Policy read confirmations against a real database (KAN-79).

Covers: toggle + audit log, own-row-only RLS, browser write refusal, active-member scope (author
included), new members, former members kept but uncounted, stale version conflict, text/name edit
asks again while labels/dates/severity/on-off keep confirmations, and workspace isolation.
"""


def _promote(team, target=None):
    target = target or team.member
    membership = team.admin.membership_in(team.workspace, target)
    response = team.admin.members(
        "set-role", team.workspace, memberId=membership["id"], role="security_admin"
    )
    assert response.status_code == 200, response.text


def _edit(actor, workspace: str, policy: dict, **changes) -> dict:
    body = {
        "name": policy["name"],
        "description": policy["description"],
        "labels": policy["labels"],
        "severity": policy["severity"],
        "effectiveFrom": policy.get("effectiveFrom"),
        "effectiveUntil": policy.get("effectiveUntil"),
        "status": "active",
        "expectedVersion": policy["version"],
        **changes,
    }
    if "labels" in changes and policy["status"] in ("active", "inactive"):
        body["baseLabels"] = policy["labels"]
    response = actor.put(f"/policies/{policy['id']}", workspace, json=body)
    assert response.status_code == 200, response.text
    return response.json()


def _toggle(actor, workspace: str, policy_id: str, required: bool):
    return actor.patch(
        f"/policies/{policy_id}/read-confirmation", workspace, json={"required": required}
    )


def _confirm(actor, workspace: str, policy_id: str, expected_version: int):
    return actor.post(
        f"/policies/{policy_id}/read-confirmation/confirm",
        workspace,
        json={"expectedVersion": expected_version},
    )


def _by_id(items: list[dict], policy_id: str) -> dict:
    return next(item for item in items if item["id"] == policy_id)


def _audit_actions(team, policy_id: str) -> list[dict]:
    response = team.admin.get(
        f"/workspaces/{team.workspace}/audit-log",
        params={"category": "policies", "target_id": policy_id},
    )
    assert response.status_code == 200, response.text
    return response.json()["items"]


def test_toggle_is_admin_only_audited_and_keeps_policy_version(team):
    policy = team.admin.policy(team.workspace, name="AI tools", description="Ask first.")

    # Reviewer cannot turn it on.
    assert _toggle(team.member, team.workspace, policy["id"], True).status_code == 403

    # Owner turns it on without bumping policy version.
    on = _toggle(team.admin, team.workspace, policy["id"], True)
    assert on.status_code == 200, on.text
    assert on.json() == {
        "policyId": policy["id"],
        "workspaceId": team.workspace,
        "required": True,
        "readConfirmationVersion": 1,
    }
    listed = _by_id(team.admin.get("/policies", team.workspace).json(), policy["id"])
    assert listed["version"] == 1
    assert listed["readConfirmationRequired"] is True
    assert listed["readConfirmationVersion"] == 1
    # Author is asked too.
    assert listed["needsReadConfirmation"] is True

    # Calling with the same value does not write a second audit line.
    assert _toggle(team.admin, team.workspace, policy["id"], True).status_code == 200

    # Security admin can turn it off.
    _promote(team)
    off = _toggle(team.member, team.workspace, policy["id"], False)
    assert off.status_code == 200, off.text
    assert off.json()["required"] is False

    entries = _audit_actions(team, policy["id"])
    read_entries = [e for e in entries if e["action"].startswith("policy.read_confirmation_")]
    assert [e["action"] for e in read_entries] == [
        "policy.read_confirmation_turned_off",
        "policy.read_confirmation_turned_on",
    ]
    assert read_entries[0]["category"] == "policies"
    assert read_entries[0]["actor"]["id"] == team.member.id
    assert read_entries[1]["actor"]["id"] == team.admin.id


def test_confirm_only_current_version_and_only_for_self(team, person, db, anon):
    outsider = person("Outsider")
    policy = team.admin.policy(team.workspace, name="Secrets", description="Never commit keys.")
    assert _toggle(team.admin, team.workspace, policy["id"], True).status_code == 200

    # Extra userId field is refused.
    spoof = team.member.post(
        f"/policies/{policy['id']}/read-confirmation/confirm",
        team.workspace,
        json={"expectedVersion": 1, "userId": team.admin.id},
    )
    assert spoof.status_code == 422

    # Outsider from another workspace gets 403.
    assert _confirm(outsider, team.workspace, policy["id"], 1).status_code == 403

    # Reviewer confirms v1; double-click is idempotent.
    first = _confirm(team.member, team.workspace, policy["id"], 1)
    assert first.status_code == 200, first.text
    assert first.json()["alreadyConfirmed"] is False
    second = _confirm(team.member, team.workspace, policy["id"], 1)
    assert second.status_code == 200, second.text
    assert second.json()["alreadyConfirmed"] is True
    assert second.json()["confirmedAt"] == first.json()["confirmedAt"]

    # Database refuses direct writes from anon and authenticated browser roles.
    direct = {
        "workspace_id": team.workspace,
        "policy_id": policy["id"],
        "policy_version": 1,
        "user_id": team.admin.id,
    }
    assert not anon.insert("policy_read_confirmations", direct).is_success
    assert not team.member.rest.insert("policy_read_confirmations", direct).is_success
    assert not team.admin.rest.insert("policy_read_confirmations", direct).is_success
    assert not team.member.rest.rpc(
        "confirm_policy_read",
        {
            "p_workspace_id": team.workspace,
            "p_policy_id": policy["id"],
            "p_user_id": team.admin.id,
            "p_expected_version": 1,
        },
    ).is_success

    # Reviewer sees ONLY their own row via PostgREST, never admin's.
    assert db.insert("policy_read_confirmations", {**direct, "user_id": team.admin.id}).is_success
    own_rows = team.member.rest.select("policy_read_confirmations")
    assert [r["user_id"] for r in own_rows] == [team.member.id]
    assert not team.member.rest.update(
        "policy_read_confirmations", {"policy_version": 99}, id=own_rows[0]["id"]
    ).is_success
    assert not team.member.rest.delete("policy_read_confirmations", id=own_rows[0]["id"]).is_success

    # Reviewer cannot see the list of who confirmed.
    assert (
        team.member.get(f"/policies/{policy['id']}/read-confirmations", team.workspace).status_code
        == 403
    )
    mine = team.member.get(f"/policies/{policy['id']}/read-confirmation", team.workspace)
    assert mine.status_code == 200, mine.text
    assert mine.json()["mine"]["confirmed"] is True
    assert "confirmed" not in mine.json()
    assert "pending" not in mine.json()

    # Cross-workspace composite FK blocks mismatched policy_id/workspace_id even for service_role.
    other_ws = outsider.new_workspace("Other")
    assert not db.insert(
        "policy_read_confirmations",
        {
            "workspace_id": other_ws,
            "policy_id": policy["id"],
            "policy_version": 1,
            "user_id": outsider.id,
        },
    ).is_success


def test_only_name_or_text_change_asks_again(team):
    policy = team.admin.policy(
        team.workspace, name="Backups", description="Daily backups.", labels=["Ops"]
    )
    assert _toggle(team.admin, team.workspace, policy["id"], True).status_code == 200
    assert _confirm(team.member, team.workspace, policy["id"], 1).status_code == 200

    # Labels, dates, severity, and off/on do NOT ask again. Updates never create labels, so add "Data" first.
    created_label = team.admin.post("/labels", team.workspace, json={"name": "Data"})
    assert created_label.status_code == 201, created_label.text
    policy = _edit(team.admin, team.workspace, policy, labels=["Ops", "Data"])
    policy = _edit(team.admin, team.workspace, policy, effectiveFrom="2026-12-01")
    policy = _edit(team.admin, team.workspace, policy, effectiveUntil="2027-12-01")
    policy = _edit(team.admin, team.workspace, policy, severity="high")
    assert (
        team.admin.patch(
            f"/policies/{policy['id']}/status", team.workspace, json={"status": "inactive"}
        ).status_code
        == 200
    )
    # Confirming while off is refused with clear conflict.
    off_confirm = _confirm(team.member, team.workspace, policy["id"], 1)
    assert off_confirm.status_code == 409
    assert off_confirm.json()["detail"]["reason"] == "not_active"
    assert (
        team.admin.patch(
            f"/policies/{policy['id']}/status", team.workspace, json={"status": "active"}
        ).status_code
        == 200
    )

    listed = _by_id(team.member.get("/policies", team.workspace).json(), policy["id"])
    assert listed["readConfirmationVersion"] == 1
    assert listed["readConfirmedVersion"] == 1
    assert listed["needsReadConfirmation"] is False

    # Changing the text bumps read_confirmation_version to the new policy version.
    policy = _edit(team.admin, team.workspace, policy, description="Hourly encrypted backups.")
    assert policy["version"] > 1
    listed = _by_id(team.member.get("/policies", team.workspace).json(), policy["id"])
    assert listed["readConfirmationVersion"] == policy["version"]
    assert listed["readConfirmedVersion"] == 1
    assert listed["needsReadConfirmation"] is True

    # Confirming the old version is refused with 409 and currentVersion.
    stale = _confirm(team.member, team.workspace, policy["id"], 1)
    assert stale.status_code == 409
    assert stale.json()["detail"]["reason"] == "version_changed"
    assert stale.json()["detail"]["currentVersion"] == policy["version"]

    # Confirming the current version succeeds.
    fresh = _confirm(team.member, team.workspace, policy["id"], policy["version"])
    assert fresh.status_code == 200, fresh.text

    # Changing the name also asks again.
    policy = _edit(team.admin, team.workspace, policy, name="Encrypted backups")
    listed = _by_id(team.member.get("/policies", team.workspace).json(), policy["id"])
    assert listed["readConfirmationVersion"] == policy["version"]
    assert listed["needsReadConfirmation"] is True


def test_new_members_are_asked_and_former_members_are_kept_but_uncounted(team, person, db):
    policy = team.admin.policy(team.workspace, name="MFA", description="Use passkeys or TOTP.")
    assert _toggle(team.admin, team.workspace, policy["id"], True).status_code == 200
    assert _confirm(team.member, team.workspace, policy["id"], 1).status_code == 200

    # New member joins and is immediately asked.
    newcomer = person("Newcomer")
    assert newcomer.join(team.admin.join_code(team.workspace)["code"]).status_code == 200
    newcomer_item = _by_id(newcomer.get("/policies", team.workspace).json(), policy["id"])
    assert newcomer_item["needsReadConfirmation"] is True

    # Former member leaves/is removed: answer stays in DB, excluded from Owner counts.
    membership = team.admin.membership_in(team.workspace, team.member)
    removed = team.admin.members("remove", team.workspace, memberId=membership["id"])
    assert removed.status_code == 200, removed.text

    kept = db.select("policy_read_confirmations", policy_id=policy["id"], user_id=team.member.id)
    assert len(kept) == 1

    # Former member can no longer see their confirmation via PostgREST or API.
    assert team.member.rest.select("policy_read_confirmations") == []
    assert _confirm(team.member, team.workspace, policy["id"], 1).status_code == 403

    report = team.admin.get(f"/policies/{policy['id']}/read-confirmations", team.workspace)
    assert report.status_code == 200, report.text
    body = report.json()
    assert body["confirmedCount"] == 0
    assert body["totalCount"] == 2  # admin (author) + newcomer
    assert {p["userId"] for p in body["pending"]} == {team.admin.id, newcomer.id}

    # Turning off keeps answers in DB.
    assert _toggle(team.admin, team.workspace, policy["id"], False).status_code == 200
    assert len(db.select("policy_read_confirmations", policy_id=policy["id"])) == 1
    assert _confirm(newcomer, team.workspace, policy["id"], 1).status_code == 409


def test_draft_policy_can_enable_setting_but_cannot_be_confirmed_until_active(team):
    draft = team.admin.policy(team.workspace, name="Draft rule", status="draft")
    assert _toggle(team.admin, team.workspace, draft["id"], True).status_code == 200
    item = _by_id(team.member.get("/policies", team.workspace).json(), draft["id"])
    assert item["readConfirmationRequired"] is True
    assert item["needsReadConfirmation"] is False

    refused = _confirm(team.member, team.workspace, draft["id"], 1)
    assert refused.status_code == 409
    assert refused.json()["detail"]["reason"] == "not_active"


def test_other_workspace_policy_returns_404(team, person):
    other = person("Other")
    other_ws = other.new_workspace("Other WS")
    other_policy = other.policy(other_ws, name="Secret WS policy")

    assert _toggle(team.admin, team.workspace, other_policy["id"], True).status_code == 404
    assert _confirm(team.admin, team.workspace, other_policy["id"], 1).status_code == 404
    assert (
        team.admin.get(
            f"/policies/{other_policy['id']}/read-confirmation", team.workspace
        ).status_code
        == 404
    )
    assert (
        team.admin.get(
            f"/policies/{other_policy['id']}/read-confirmations", team.workspace
        ).status_code
        == 404
    )


def test_bulk_status_change_keeps_confirmations_and_does_not_reask(team):
    policy = team.admin.policy(team.workspace, name="Bulk rule", description="Stay confirmed.")
    assert _toggle(team.admin, team.workspace, policy["id"], True).status_code == 200
    assert _confirm(team.member, team.workspace, policy["id"], 1).status_code == 200

    off = team.admin.post(
        "/policies/bulk",
        team.workspace,
        json={"action": "deactivate", "items": [{"id": policy["id"]}]},
    )
    assert off.status_code == 200, off.text
    assert [item["result"] for item in off.json()] == ["changed"]

    on = team.admin.post(
        "/policies/bulk",
        team.workspace,
        json={"action": "activate", "items": [{"id": policy["id"]}]},
    )
    assert on.status_code == 200, on.text
    assert [item["result"] for item in on.json()] == ["changed"]

    listed = _by_id(team.member.get("/policies", team.workspace).json(), policy["id"])
    assert listed["readConfirmationVersion"] == 1
    assert listed["readConfirmedVersion"] == 1
    assert listed["needsReadConfirmation"] is False

    read_entries = [
        e
        for e in _audit_actions(team, policy["id"])
        if e["action"].startswith("policy.read_confirmation_")
    ]
    assert [e["action"] for e in read_entries] == ["policy.read_confirmation_turned_on"]


# --- Request and remind messages (KAN-84) ---


def _read_notifications(db, workspace_id: str, policy_id: str | None = None) -> list[dict]:
    rows = db.select(
        "notifications",
        workspace_id=workspace_id,
        type="workspace.policy_read_required",
    )
    if policy_id is None:
        return rows
    return [row for row in rows if (row.get("data") or {}).get("policy_id") == policy_id]


def _remind(actor, workspace_id: str, policy_id: str):
    return actor.post(f"/policies/{policy_id}/read-confirmations/remind", workspace_id)


def test_request_messages_sent_once_per_version_and_for_active_only(team, person, db):
    former = person("Former")
    assert former.join(team.admin.join_code(team.workspace)["code"]).status_code == 200
    former_row = team.admin.membership_in(team.workspace, former)
    assert team.admin.members(
        "set-status", team.workspace, memberId=former_row["id"], status="disabled"
    ).is_success

    draft = team.admin.policy(team.workspace, name="Draft read policy", status="draft")
    assert _toggle(team.admin, team.workspace, draft["id"], True).status_code == 200
    assert _read_notifications(db, team.workspace, draft["id"]) == []

    policy = team.admin.policy(team.workspace, name="Using AI tools at work", description="Ask.")
    assert _toggle(team.admin, team.workspace, policy["id"], True).status_code == 200

    rows = _read_notifications(db, team.workspace, policy["id"])
    assert {row["user_id"] for row in rows} == {team.admin.id, team.member.id}
    assert former.id not in {row["user_id"] for row in rows}
    sample = rows[0]
    assert sample["title"] == "Please read “Using AI tools at work” and confirm"
    assert sample["body"] == "Open the policy, read it, then choose “I have read this”."
    assert sample["link"] == f"/{team.workspace}/policies/{policy['id']}"
    assert sample["dedupe_key"] == f"policy-read:{policy['id']}:1"

    # Toggle off and back on, and edit severity only: never sends a second message for version 1.
    assert _toggle(team.admin, team.workspace, policy["id"], False).status_code == 200
    assert _toggle(team.admin, team.workspace, policy["id"], True).status_code == 200
    policy = _edit(team.admin, team.workspace, policy, severity="high")
    assert len(_read_notifications(db, team.workspace, policy["id"])) == 2

    # Mark admin's version 1 notification read so we can verify read history stays while unread is replaced.
    admin_v1 = next(row for row in rows if row["user_id"] == team.admin.id)
    assert db.update(
        "notifications",
        {"read_at": "2026-12-27T12:00:00+00:00"},
        id=admin_v1["id"],
    ).is_success

    # Editing text creates a new confirmation version (3, since severity bumped version 1 -> 2),
    # sends one new message per active member, and clears each person's older unread request.
    policy = _edit(team.admin, team.workspace, policy, description="Updated rule.")
    assert policy["version"] == 3
    all_rows = _read_notifications(db, team.workspace, policy["id"])
    rows_v3 = [row for row in all_rows if row["dedupe_key"] == f"policy-read:{policy['id']}:3"]
    assert {row["user_id"] for row in rows_v3} == {team.admin.id, team.member.id}
    unread_rows = [row for row in all_rows if row["read_at"] is None]
    assert {row["dedupe_key"] for row in unread_rows} == {f"policy-read:{policy['id']}:3"}
    assert len(unread_rows) == 2
    assert any(row["id"] == admin_v1["id"] for row in all_rows)


def test_new_member_and_muted_preferences(team, person, db):
    policy = team.admin.policy(team.workspace, name="Security basics", description="Read me.")
    assert _toggle(team.admin, team.workspace, policy["id"], True).status_code == 200

    newcomer = person("Newcomer")
    assert newcomer.join(team.admin.join_code(team.workspace)["code"]).status_code == 200
    newcomer_rows = [
        row
        for row in _read_notifications(db, team.workspace, policy["id"])
        if row["user_id"] == newcomer.id
    ]
    assert len(newcomer_rows) == 1

    muted = person("Muted")
    assert muted.put(
        "/me/notifications/preferences", json={"app": True, "workspace": False}
    ).is_success
    assert muted.join(team.admin.join_code(team.workspace)["code"]).status_code == 200
    assert not [
        row
        for row in _read_notifications(db, team.workspace, policy["id"])
        if row["user_id"] == muted.id
    ]


def test_remind_is_admin_only_once_a_day_and_handles_concurrency(team, person, db):
    from concurrent.futures import ThreadPoolExecutor

    outsider = person("Outsider")
    policy = team.admin.policy(team.workspace, name="Using AI tools at work", description="Ask.")
    assert _toggle(team.admin, team.workspace, policy["id"], True).status_code == 200
    assert _confirm(team.admin, team.workspace, policy["id"], 1).status_code == 200

    # Reviewer and outsider cannot remind.
    assert _remind(team.member, team.workspace, policy["id"]).status_code == 403
    assert _remind(outsider, team.workspace, policy["id"]).status_code == 403

    # Concurrent clicks send exactly one reminder round (200 + 409).
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(_remind, team.admin, team.workspace, policy["id"]) for _ in range(2)]
        responses = [f.result() for f in futures]

    statuses = sorted(r.status_code for r in responses)
    assert statuses == [200, 409], [r.text for r in responses]
    ok = next(r for r in responses if r.status_code == 200).json()
    blocked = next(r for r in responses if r.status_code == 409).json()
    assert ok["remindedCount"] == 1
    assert ok["pendingCount"] == 1
    assert ok["nextRemindAt"]
    assert team.member.id not in str(ok) and team.member.name not in str(ok)
    assert blocked["detail"]["reason"] == "cooldown"
    assert blocked["detail"]["nextRemindAt"] == ok["nextRemindAt"]

    reminders = [
        row
        for row in _read_notifications(db, team.workspace, policy["id"])
        if row["dedupe_key"].startswith(f"policy-read-remind:{policy['id']}:1:")
    ]
    assert [row["user_id"] for row in reminders] == [team.member.id]
    assert reminders[0]["title"] == "Reminder: please read “Using AI tools at work”"

    # Once the 24-hour window passes and everyone confirms, remind returns 0 without blocking.
    assert db.update(
        "policy_read_reminders",
        {"last_reminded_at": "2020-01-01T00:00:00+00:00"},
        policy_id=policy["id"],
    ).is_success
    assert _confirm(team.member, team.workspace, policy["id"], 1).status_code == 200
    done = _remind(team.admin, team.workspace, policy["id"])
    assert done.status_code == 200, done.text
    assert done.json()["remindedCount"] == 0
    assert done.json()["pendingCount"] == 0
    assert done.json()["nextRemindAt"] is None


def test_remind_refuses_off_or_unrequired_policy_and_direct_browser_access(team, db, anon):
    policy = team.admin.policy(team.workspace, name="Optional policy", description="No read.")
    assert _remind(team.admin, team.workspace, policy["id"]).status_code == 409

    assert _toggle(team.admin, team.workspace, policy["id"], True).status_code == 200
    assert (
        team.admin.patch(
            f"/policies/{policy['id']}/status", team.workspace, json={"status": "inactive"}
        ).status_code
        == 200
    )
    assert _remind(team.admin, team.workspace, policy["id"]).status_code == 409
    assert db.select("policy_read_reminders", order="policy_id", policy_id=policy["id"]) == []
    assert not team.admin.rest.http.get(
        "policy_read_reminders", params={"select": "policy_id", "policy_id": f"eq.{policy['id']}"}
    ).is_success
    assert not anon.http.get(
        "policy_read_reminders", params={"select": "policy_id", "policy_id": f"eq.{policy['id']}"}
    ).is_success


def test_release_reminder_slot_and_stale_cleanup_rpc(team, db):
    policy = team.admin.policy(team.workspace, name="Cleanup check", description="v1.")
    assert _toggle(team.admin, team.workspace, policy["id"], True).status_code == 200

    first = _remind(team.admin, team.workspace, policy["id"])
    assert first.status_code == 200, first.text
    row = db.select("policy_read_reminders", order="policy_id", policy_id=policy["id"])[0]
    released = db.rpc(
        "release_policy_read_reminder",
        {
            "p_workspace_id": team.workspace,
            "p_policy_id": policy["id"],
            "p_reminded_at": row["last_reminded_at"],
        },
    )
    assert released.is_success and released.json() is True
    assert db.select("policy_read_reminders", order="policy_id", policy_id=policy["id"]) == []

    # Now remind succeeds immediately again.
    again = _remind(team.admin, team.workspace, policy["id"])
    assert again.status_code == 200, again.text
