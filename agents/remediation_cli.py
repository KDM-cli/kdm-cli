"""Interactive, single-write Deployment remediation. Requires a trusted local kubectl."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
from urllib.parse import urlsplit
import re
import subprocess
import sys
import tempfile
import time
import uuid

from remediation.planner import deployment_evidence, deployment_patch
from remediation.verifier import verify_deployment_change


def run_kubectl(args):
    result = subprocess.run(["kubectl", "--request-timeout=8s", *args], stdin=subprocess.DEVNULL,
                            capture_output=True, timeout=10, check=False)
    if result.returncode:
        # stderr and object bodies can include cluster data outside the audit schema.
        raise RuntimeError(f"kubectl returned exit code {result.returncode}")
    return result.stdout


@contextmanager
def frozen_context(context):
    # Pin the selected server, CA and credentials across approval and execution.
    raw = run_kubectl(["--context=" + context, "config", "view", "--raw", "--minify", "--flatten", "-o", "json"])
    config = json.loads(raw)
    if config["current-context"] != context or len(config["clusters"]) != 1:
        raise ValueError("Could not pin requested context")
    cluster = config["clusters"][0]
    endpoint = urlsplit(cluster["cluster"]["server"])
    if endpoint.scheme not in ("https", "http") or not endpoint.hostname or endpoint.username or endpoint.password or endpoint.query or endpoint.fragment:
        raise ValueError("Expected a Kubernetes server URL without embedded credentials")
    with tempfile.TemporaryDirectory(prefix="kdm-context-") as directory:
        path = Path(directory) / "config"
        with open(path, "xb", opener=private_file) as f:
            f.write(raw)
        yield ["--kubeconfig=" + str(path), "--context=" + context], {
            "context": context, "cluster": cluster["name"], "server": cluster["cluster"]["server"],
        }


def private_file(path, flags):
    return os.open(path, flags, 0o600)


def remediate(args, scope, cluster, record, confirm, call=run_kubectl):
    base = [*scope, "--namespace=" + args.namespace]
    target = "deployments.apps/" + args.name

    def read():
        return deployment_evidence(json.loads(call([*base, "get", target, "-o", "json"])), args.namespace, args.name)

    before = read()
    patch = deployment_patch(args.action, before, args.after_uid, args.after_generation)
    pause = patch[-1]["value"]
    proposal = {
        **cluster, "target": "apps/v1 Deployment", "action": args.action, "before": before, "patch": patch,
        "expected": "Controller observes the paused spec" if pause else "Controller completes the pending rollout",
        "rollback": "Fresh approval to resume if updates are still pending" if pause else
                    "Restore pause with a fresh approval for the returned UID and generation",
        "consequence": "Pausing does not revert already updated Pods." if pause else
                       "Resuming can replace Pods. Restoring the pause cannot undo completed replacements.",
    }
    token = hashlib.sha256(json.dumps(proposal, sort_keys=True).encode()).hexdigest()[:16]
    started = time.monotonic()
    record("proposed", {"proposal": token, **proposal})
    if not confirm(proposal, token):
        record("cancelled", {})
        return "cancelled"
    record("approved", {"proposal": token})
    allowed = call([*base, "auth", "can-i", "patch", target]).strip()
    if allowed != b"yes":
        raise ValueError("Patch permission denied")
    if read() != before or time.monotonic() - started > 120:
        raise ValueError("Proposal expired or Deployment changed")
    record("dispatch", {"proposal": token})
    patched = None
    try:
        resource = json.loads(call([*base, "patch", target, "--type=json", "-p", json.dumps(patch), "-o", "json"]))
        patched = deployment_evidence(resource, args.namespace, args.name)
        record("acknowledged", patched)
        fresh = read()
        outcome = verify_deployment_change(before, patched, fresh, pause)
        record("verification", {"outcome": outcome, "evidence": fresh})
        if not pause and patched["uid"] == before["uid"] and patched["generation"] == before["generation"] + 1 and not patched["paused"]:
            print("Restore the pause with the same context, namespace and name using restore-pause"
                  f" --after-uid {patched['uid']} --after-generation {patched['generation']}")
        return outcome
    except (OSError, subprocess.SubprocessError, ValueError, RuntimeError, KeyError) as error:
        details = {"outcome": "inconclusive", "errorType": type(error).__name__}
        # A timeout can follow an accepted write. Re-read once without retrying the patch.
        if patched is None:
            try:
                details["evidence"] = read()
            except (OSError, subprocess.SubprocessError, ValueError, RuntimeError, KeyError):
                pass
        record("verification", details)
        return "inconclusive"


def confirm(proposal, token):
    print(json.dumps(proposal, indent=2, ensure_ascii=True))
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        return False
    try:
        return input(f"Type {token} to approve this exact patch, or Enter to cancel: ") == token
    except EOFError:
        return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["resume-deployment", "restore-pause"])
    parser.add_argument("name")
    parser.add_argument("--namespace", required=True)
    parser.add_argument("--context", required=True)
    parser.add_argument("--after-uid")
    parser.add_argument("--after-generation", type=int)
    args = parser.parse_args()
    dns_label = r"[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?"
    if not re.fullmatch(dns_label, args.namespace) or len(args.name) > 253 or not all(
            re.fullmatch(dns_label, label) for label in args.name.split(".")):
        parser.error("Invalid Kubernetes namespace or resource name")
    directory = Path.home() / ".kdm" / "remediation"
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = directory / f"{uuid.uuid4()}.jsonl"
    with open(path, "x", opener=private_file) as audit:
        def record(event, fields):
            audit.write(json.dumps({"time": time.time(), "event": event, **fields}) + "\n")
            audit.flush()
            os.fsync(audit.fileno())

        print(f"Audit: {path}", flush=True)
        try:
            with frozen_context(args.context) as (scope, cluster):
                outcome = remediate(args, scope, cluster, record, confirm)
        except KeyboardInterrupt:
            record("interrupted", {"message": "Check the target if dispatch was recorded"})
            return 130
        except (OSError, ValueError, RuntimeError, KeyError, subprocess.SubprocessError) as error:
            record("stopped", {"errorType": type(error).__name__})
            print(f"Remediation stopped: {error}", file=sys.stderr)
            return 1
        print(f"Remediation outcome: {outcome}")
        return 0 if outcome in ("successful", "cancelled") else 1


if __name__ == "__main__":
    sys.exit(main())
