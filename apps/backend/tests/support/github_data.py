"""Minimal GitHub API payloads with only the fields Policy Desk reads."""


def installation(installation_id=1, login="octo", account_type="Organization", **extra) -> dict:
    return {"id": installation_id, "account": {"login": login, "type": account_type}, **extra}


def repository(repository_id=10, name="web-app", owner="octo", **extra) -> dict:
    return {
        "id": repository_id,
        "name": name,
        "full_name": f"{owner}/{name}",
        "owner": {"login": owner},
        "html_url": f"https://github.com/{owner}/{name}",
        "default_branch": "main",
        "private": True,
        "description": "Policy Desk web application",
        "language": "TypeScript",
        "stargazers_count": 12,
        "forks_count": 3,
        "visibility": "private",
        "updated_at": "2026-01-05T00:00:00Z",
        **extra,
    }


def pull_request(pr_id=100, number=1, **extra) -> dict:
    return {
        "id": pr_id,
        "number": number,
        "title": f"PR {number}",
        "body": "Body",
        "state": "open",
        "draft": False,
        "html_url": f"https://github.com/octo/web-app/pull/{number}",
        "user": {"login": "dev", "avatar_url": "https://example.com/a.png"},
        "head": {"ref": "feature", "sha": "head-sha"},
        "base": {"ref": "main", "sha": "base-sha"},
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-02T00:00:00Z",
        "closed_at": None,
        "merged_at": None,
        **extra,
    }


def changed_file(filename="src/app.py", status="modified", **extra) -> dict:
    return {
        "filename": filename,
        "status": status,
        "additions": 2,
        "deletions": 1,
        "changes": 3,
        "patch": "@@",
        "sha": "blob",
        **extra,
    }
