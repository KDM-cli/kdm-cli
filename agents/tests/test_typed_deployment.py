"""Deployment transaction tests. The fake API enforces both JSON Patch tests."""
import copy
import json
from types import SimpleNamespace

import pytest

from remediation_cli import remediate


class Cluster:
    def __init__(self):
        self.obj = {
            "apiVersion": "apps/v1", "kind": "Deployment",
            "metadata": {"namespace": "demo", "name": "api", "resourceVersion": "8", "uid": "uid-a", "generation": 3},
            "spec": {"paused": True, "replicas": 2},
            "status": {"observedGeneration": 3, "updatedReplicas": 1, "availableReplicas": 1, "replicas": 2},
        }
        self.permission = b"yes"
        self.patches = []
        self.after_patch = lambda obj: None
        self.race = False
        self.events = []

    def call(self, args):
        assert args[:2] == ["--context=c", "--namespace=demo"]
        verb, *rest = args[2:]
        if verb == "auth":
            assert rest == ["can-i", "patch", "deployments.apps/api"]
            return self.permission
        assert rest[0] == "deployments.apps/api"
        if verb == "get":
            return json.dumps(self.obj)
        assert verb == "patch" and rest[1:3] == ["--type=json", "-p"]
        patch = json.loads(rest[3])
        self.patches.append(patch)
        meta = self.obj["metadata"]
        if self.race:
            meta["resourceVersion"] = "99"
        if [item["value"] for item in patch[:2]] != [meta["uid"], meta["resourceVersion"]]:
            raise RuntimeError("conflict")
        assert [item["path"] for item in patch] == ["/metadata/uid", "/metadata/resourceVersion", "/spec/paused"]
        assert [item["op"] for item in patch] == ["test", "test", "add"]
        self.obj["spec"]["paused"] = patch[-1]["value"]
        meta["resourceVersion"] = str(int(meta["resourceVersion"]) + 1)
        meta["generation"] += 1
        reply = json.dumps(self.obj)
        self.after_patch(self.obj)
        return reply

    def run(self, action="resume-deployment", confirm=lambda proposal, token: True, **flags):
        args = SimpleNamespace(action=action, namespace="demo", name="api", **{"after_uid": None, "after_generation": None, **flags})
        return remediate(args, ["--context=c"], {"context": "c", "cluster": "one", "server": "https://test"},
                         lambda event, fields: self.events.append((event, copy.deepcopy(fields))), confirm, self.call)


def observed(obj):
    obj["status"].update(observedGeneration=obj["metadata"]["generation"], updatedReplicas=2, availableReplicas=2)


def test_resume_and_separately_approved_rollback():
    api = Cluster()
    api.after_patch = observed
    assert api.run() == "successful"
    assert [event for event, _ in api.events] == ["proposed", "approved", "dispatch", "acknowledged", "verification"]
    assert api.events[0][1]["before"]["updated"] == 1
    assert api.events[-1][1]["evidence"]["updated"] == 2
    args = dict(after_uid="uid-a", after_generation=4)
    assert api.run("restore-pause", lambda *_: False, **args) == "cancelled"
    assert len(api.patches) == 1
    assert api.run("restore-pause", **args) == "successful"
    assert [p[-1]["value"] for p in api.patches] == [False, True]


@pytest.mark.parametrize("field,value", [("uid", "replacement"), ("resourceVersion", "10"), ("generation", 4)])
def test_changed_after_approval(field, value):
    api = Cluster()

    def confirm(*_):
        api.obj["metadata"][field] = value
        return True

    with pytest.raises(ValueError, match="changed"):
        api.run(confirm=confirm)
    assert not api.patches


@pytest.mark.parametrize("action", ["delete-pod", "restore-pause"])
def test_reject_action_and_rollback_mismatch(action):
    api = Cluster()
    with pytest.raises(ValueError):
        api.run(action)
    assert not api.patches


def test_permission_denied():
    api = Cluster()
    api.permission = b"no"
    with pytest.raises(ValueError, match="permission"):
        api.run()
    assert not api.patches


def test_race_between_read_and_patch_is_atomic():
    api = Cluster()
    api.race = True
    assert api.run() == "inconclusive"
    assert len(api.patches) == 1 and api.obj["spec"]["paused"]
    assert api.events[-1][1]["evidence"]["version"] == "99"


@pytest.mark.parametrize("case,expected", [
    ("pending", "partial"), ("deadline", "failed"), ("changed", "inconclusive"), ("replaced", "inconclusive"),
])
def test_verification_outcomes(case, expected):
    api = Cluster()

    def after(obj):
        if case == "deadline":
            observed(obj)
            obj["status"]["conditions"] = [{"type": "Progressing", "status": "False", "reason": "ProgressDeadlineExceeded"}]
        elif case == "changed":
            obj["metadata"]["generation"] += 1
        elif case == "replaced":
            obj["metadata"]["uid"] = "replacement"

    api.after_patch = after
    assert api.run() == expected
    assert len(api.patches) == 1


def test_stale_rollback_generation():
    api = Cluster()
    api.run()
    with pytest.raises(ValueError, match="unchanged spec generation"):
        api.run("restore-pause", after_uid="uid-a", after_generation=3)
    assert len(api.patches) == 1


def test_expired_proposal(monkeypatch):
    api = Cluster()
    times = iter([0, 121])
    monkeypatch.setattr("remediation_cli.time.monotonic", lambda: next(times))
    with pytest.raises(ValueError, match="expired"):
        api.run()
    assert not api.patches


def test_lost_response_after_write_does_not_repeat_mutation():
    api = Cluster()

    def lost_reply(_obj):
        raise TimeoutError("reply lost")

    api.after_patch = lost_reply
    assert api.run() == "inconclusive"
    assert len(api.patches) == 1
    assert api.events[-1][1]["evidence"]["paused"] is False


def test_rejects_noninteractive_approval(monkeypatch):
    from remediation_cli import confirm
    monkeypatch.setattr("sys.stdin.isatty", lambda: False)
    assert confirm({"patch": []}, "token") is False
