import re
from base64 import b64decode
from binascii import Error as Base64Error
from dataclasses import dataclass

import yaml

from policydesk_api.integrations.github_actions import WORKFLOW_BYTES
from policydesk_api.integrations.workflow_yaml import load_workflow
from policydesk_api.schemas.scanner_repository import ScannerJobFile, ScannerProblem
from policydesk_api.services.scanner_setup_files import SCAN_JOB, gate_app_id

WORKFLOW_PATH = re.compile(r"\.github/workflows/[A-Za-z0-9_. -]{1,200}\.ya?ml")
SCANNER_ACTION = re.compile(r"senoirproject-muict/securityscanner-scanner/action@([^\s@]+)", re.I)
PIN = re.compile(r"[a-f0-9]{40}", re.I)
UPLOAD_ACTION = re.compile(r"actions/upload-artifact@[^\s@]+", re.I)
CHECKOUT_ACTION = re.compile(r"actions/checkout@[^\s@]+", re.I)
JOB_ID = re.compile(r"[A-Za-z_][A-Za-z0-9_-]*")
MAX_GLOBS = 256


@dataclass(frozen=True)
class Workflow:
    job_name: str | None
    pinned_sha: str | None
    problems: list[ScannerProblem]
    scans_pull_requests: bool = False
    gate_app_id: int | None = None


def file_content(blob: dict) -> bytes | None:
    if blob.get("type") != "file" or blob.get("encoding") != "base64":
        return None
    data = blob.get("content")
    if not isinstance(data, str) or len(data) > WORKFLOW_BYTES * 2:
        return None
    try:
        result = b64decode("".join(data.split()), validate=True)
    except (Base64Error, ValueError):
        return None
    return result if len(result) <= WORKFLOW_BYTES else None


def inspect_workflow(
    blob: dict | None, check_name: str | None, artifact_name: str
) -> Workflow | None:
    data = file_content(blob) if blob else None
    workflow = load_workflow(data) if data is not None else None
    if not workflow:
        return None
    scanners = []
    for job_id, job in workflow["jobs"].items():
        if not isinstance(job_id, str) or not JOB_ID.fullmatch(job_id):
            continue
        steps = job.get("steps", [])
        for step in steps:
            uses = step.get("uses")
            match = SCANNER_ACTION.fullmatch(uses) if isinstance(uses, str) else None
            if match:
                name = job.get("name", job_id)
                scanners.append((name, steps, step, match[1]))
    if not scanners:
        return None
    # The generated two-job workflow names its own scanner job, whatever an older setting says.
    app_id = gate_app_id(workflow)
    triggers = workflow.get("on")
    pulls = "pull_request" in (triggers if isinstance(triggers, (list, dict)) else [triggers])
    if app_id is not None:
        check_name = SCAN_JOB
    matches = [scanner for scanner in scanners if check_name is None or scanner[0] == check_name]
    if len(matches) != 1 or not isinstance(matches[0][0], str):
        return Workflow(
            None,
            None,
            [
                ScannerProblem(
                    code="scanner_job_ambiguous" if matches else "scanner_job_missing",
                    fix="Choose a job name that identifies one scanner job in Scanner settings.",
                )
            ],
        )

    name, steps, scanner, ref = matches[0]
    problems = []
    pinned_sha = ref.lower() if PIN.fullmatch(ref) else None
    if pinned_sha is None:
        problems.append(
            ScannerProblem(
                code="action_not_pinned", fix="Pin the scanner action to a full commit SHA."
            )
        )
    before_scan = steps[: steps.index(scanner)]
    if not any(
        CHECKOUT_ACTION.fullmatch(step.get("uses") or "")
        and isinstance(step.get("with"), dict)
        and step["with"].get("fetch-depth") == "0"
        for step in before_scan
        if isinstance(step.get("uses"), str)
    ):
        problems.append(
            ScannerProblem(
                code="shallow_checkout",
                fix="Set fetch-depth to 0 on the checkout before the scanner.",
            )
        )

    step_id = scanner.get("id")
    if (
        not isinstance(step_id, str)
        or not JOB_ID.fullmatch(step_id)
        or not any(
            _uploads_record(step, step_id, artifact_name)
            for step in steps[steps.index(scanner) + 1 :]
        )
    ):
        problems.append(
            ScannerProblem(
                code="record_upload_missing",
                fix="Add a Save the scan record step that uploads the scanner's audit-file output.",
            )
        )
    return Workflow(name, pinned_sha, problems, pulls, app_id)


def _uploads_record(step: dict, scanner_id: str, artifact_name: str) -> bool:
    uses, inputs = step.get("uses"), step.get("with")
    if (
        not isinstance(uses, str)
        or not UPLOAD_ACTION.fullmatch(uses)
        or not isinstance(inputs, dict)
    ):
        return False
    path = inputs.get("path")
    output = r"\$\{\{\s*steps\." + re.escape(scanner_id) + r"\.outputs\.audit-file\s*\}\}"
    return (
        inputs.get("name") == artifact_name
        and isinstance(path, str)
        and re.fullmatch(output, path.strip()) is not None
    )


def inspect_job_file(blob: dict | None) -> tuple[ScannerJobFile | None, ScannerProblem | None]:
    defaults = ScannerJobFile(
        present=blob is not None, skills=["skills/**"], knowledge=["knowledge/**"]
    )
    if blob is None:
        return defaults, None

    field = "job.yml"
    try:
        data = file_content(blob)
        if data is None:
            raise ValueError("Use a regular, readable YAML file at the repository root.")
        loader = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
        for event in yaml.parse(data, Loader=loader):
            if getattr(event, "anchor", None) is not None:
                raise ValueError("Remove YAML anchors and aliases.")
        config = yaml.load(data, Loader=loader)
        if not isinstance(config, dict) or config.keys() - {"job", "input"}:
            raise ValueError("Use a YAML mapping with only the optional job and input keys.")
        field = "job"
        job = config.get("job", {})
        if not isinstance(job, dict) or job.keys() - {"name"}:
            raise ValueError("Use a mapping with an optional name.")
        field = "job.name"
        if "name" in job and not isinstance(job["name"], str):
            raise ValueError("Use a string for the job name.")
        field = "input"
        inputs = config.get("input", {})
        if not isinstance(inputs, dict) or inputs.keys() - {"skills", "knowledge"}:
            raise ValueError("Use a mapping with optional skills and knowledge lists.")
        for key in ("skills", "knowledge"):
            field = f"input.{key}"
            if key in inputs:
                globs = inputs[key]
                if (
                    not isinstance(globs, list)
                    or len(globs) > MAX_GLOBS
                    or not all(_valid_glob(glob) for glob in globs)
                ):
                    raise ValueError(
                        "Use a list of repository-relative globs without parent traversal."
                    )
                setattr(defaults, key, globs)
    except (yaml.YAMLError, UnicodeError, RecursionError):
        return None, ScannerProblem(
            code="job_file_invalid", field=field, fix="Fix the YAML syntax in the root job.yml."
        )
    except ValueError as error:
        return None, ScannerProblem(code="job_file_invalid", field=field, fix=str(error))
    return defaults, None


def _valid_glob(glob: object) -> bool:
    return (
        isinstance(glob, str)
        and 0 < len(glob) <= 1024
        and glob.isprintable()
        and not glob.startswith("/")
        and "\\" not in glob
        and ":" not in glob
        and ".." not in glob.split("/")
    )
