"""requirements.lock fixes the version of every Python package that installs and CI use."""

import tomllib
from pathlib import Path

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

BACKEND = Path(__file__).parents[2]


def pinned() -> dict[str, list[str]]:
    versions: dict[str, list[str]] = {}
    for line in (BACKEND / "requirements.lock").read_text().splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        requirement = Requirement(line)
        [specifier] = requirement.specifier
        assert specifier.operator == "==", line
        versions.setdefault(canonicalize_name(requirement.name), []).append(specifier.version)
    return versions


def test_every_dependency_is_locked_to_a_version_that_pyproject_allows():
    project = tomllib.loads((BACKEND / "pyproject.toml").read_text())
    declared = project["project"]["dependencies"] + project["dependency-groups"]["dev"]
    versions = pinned()

    for line in declared:
        requirement = Requirement(line)
        locked = versions.get(canonicalize_name(requirement.name))
        assert locked, f"{requirement.name} is not in requirements.lock"
        assert all(requirement.specifier.contains(v, prereleases=True) for v in locked), line
