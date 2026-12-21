"""Bounded parsing of workflow files that a pull request author controls.

YAML anchors and aliases let a small file share one huge node across many jobs, so walking
`jobs` x `steps` costs far more than the file size suggests. Workflow files with any anchor or
alias are refused, and the number of jobs and steps is capped, so every walk over the result is
bounded. Values stay plain strings (`BaseLoader`), so `on`, `yes` and numbers are never coerced.
"""

import yaml

MAX_JOBS = 256
MAX_STEPS = 256

_LOADER = getattr(yaml, "CBaseLoader", yaml.BaseLoader)


def load_workflow(data: bytes) -> dict | None:
    """Return the parsed workflow, or None when it is invalid or exceeds the limits."""
    try:
        for event in yaml.parse(data, Loader=_LOADER):
            if isinstance(event, yaml.AliasEvent) or getattr(event, "anchor", None) is not None:
                return None
        workflow = yaml.load(data, Loader=_LOADER)
    except (yaml.YAMLError, UnicodeError, ValueError, RecursionError):
        return None
    jobs = workflow.get("jobs") if isinstance(workflow, dict) else None
    if not isinstance(jobs, dict) or len(jobs) > MAX_JOBS:
        return None
    for job in jobs.values():
        if not isinstance(job, dict):
            return None
        steps = job.get("steps", [])
        if not isinstance(steps, list) or len(steps) > MAX_STEPS:
            return None
        if not all(isinstance(step, dict) for step in steps):
            return None
    return workflow
