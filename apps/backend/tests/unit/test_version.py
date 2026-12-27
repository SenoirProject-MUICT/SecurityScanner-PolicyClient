from pathlib import Path

import pytest

from policydesk_api.core import version


@pytest.mark.parametrize(
    ("env_version", "file_version", "expected"),
    [
        ("2.3.4", "1.2.3", "2.3.4"),
        ("v2.3.4", None, "2.3.4"),
        (None, "1.2.3\n", "1.2.3"),
        (None, "v1.2.3\n", "1.2.3"),
        ("", "1.2.3", "1.2.3"),
        ("v", "1.2.3", "1.2.3"),
        (None, None, "0.0.0"),
        (None, "\n", "0.0.0"),
    ],
)
def test_read_version(monkeypatch, tmp_path, env_version, file_version, expected):
    monkeypatch.delenv("POLICYDESK_APP_VERSION", raising=False)
    if env_version is not None:
        monkeypatch.setenv("POLICYDESK_APP_VERSION", env_version)
    # Put the module under a temporary source tree to exercise VERSION discovery.
    module_path = tmp_path / Path(version.__file__).relative_to(Path(version.__file__).parents[5])
    monkeypatch.setattr(version, "__file__", str(module_path))
    if file_version is not None:
        (tmp_path / "VERSION").write_text(file_version, encoding="utf-8")

    assert version._read_version() == expected
