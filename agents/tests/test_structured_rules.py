"""When the deterministic rules may answer, and what the council suggests otherwise."""
import unittest

from agents.rules.engine import RuleEngine
from agents.structured import accounts_for, next_steps, project
from agents.validation.validator import _find_container_in_list

CRASH = "rule.kubernetes.crashloop_backoff"
TOKENS = ("crashloopbackoff",)


def finding(text, container="app"):
    return {"text": text, "container": container, "evidenceIds": ["obs-1"]}


WAITING = finding("Container app is waiting in CrashLoopBackOff: back-off 40s restarting failed container")


class TestAccountsFor(unittest.TestCase):
    def test_supporting_findings_do_not_block_the_crashloop_rule(self):
        rows = [WAITING,
                finding("Container app previous termination, exit 1 Error at 2026-12-26T10:00:00.000Z"),
                finding("Container app restarted 5 times"),
                finding("Warning event BackOff: Back-off restarting failed container app in pod x", None)]
        self.assertTrue(accounts_for(CRASH, TOKENS, rows))

    def test_other_causes_go_to_the_specialists(self):
        for other in (finding("Container app previous termination, exit 137 OOMKilled at 2026-12-26T10:00:00.000Z"),
                      finding("ConfigMap settings not found", None),
                      finding("Container proxy is waiting in ImagePullBackOff", "proxy")):
            self.assertFalse(accounts_for(CRASH, TOKENS, [WAITING, other]), other["text"])

    def test_supporting_findings_alone_are_not_a_cause(self):
        self.assertFalse(accounts_for(CRASH, TOKENS, [finding("Container app restarted 5 times")]))


class TestBackoffWithoutWaitingState(unittest.TestCase):
    def match(self, message):
        rows = [finding(message, None), finding("Container app current termination, exit 1 Error at 2026-12-26T10:00:00.000Z")]
        start = {"target": {"workload_kind": "Pod", "workload_name": "x", "namespace": "demo"}, "findings": rows}
        bundle, _ = project(start, [{
            "id": "obs-1", "outcome": "available", "source": "items", "timestamp": "t", "kind": "Pod", "name": "x", "namespace": "demo",
            "value": {"status.containerStatuses": [
                {"name": "app", "restartCount": 4, "state": {"terminated": {"exitCode": 1, "reason": "Error"}}}]},
        }])
        return RuleEngine().get_primary_match(bundle)

    def test_backoff_event_marks_a_crash_loop(self):
        match = self.match("BackOff at 2026-12-26T10:00:00.000Z Back-off restarting failed container app in pod x_demo(1)")
        self.assertEqual(match.rule_id, CRASH)

    def test_one_exit_is_not_a_crash_loop(self):
        self.assertIsNone(self.match("Unhealthy at 2026-12-26T10:00:00.000Z Readiness probe failed"))


class TestNextSteps(unittest.TestCase):
    def test_names_the_cited_findings(self):
        steps = next_steps([WAITING, dict(finding("Unrelated"), evidenceIds=["obs-2"])], ["obs-1"])
        self.assertIn(WAITING["text"], steps[0])
        self.assertNotIn("Unrelated", " ".join(steps))

    def test_without_citations(self):
        self.assertEqual(len(next_steps([WAITING], [])), 1)


class TestContainerLookup(unittest.TestCase):
    def test_never_substitutes_another_container(self):
        rows = [{"name": "api"}, {"name": "proxy"}]
        self.assertIsNone(_find_container_in_list(rows, "worker"))
        self.assertIsNone(_find_container_in_list(rows, None))
        self.assertIsNone(_find_container_in_list(rows[:1], "worker"))
        self.assertEqual(_find_container_in_list(rows, "proxy"), rows[1])
        self.assertEqual(_find_container_in_list(rows[:1], None), rows[0])


if __name__ == "__main__":
    unittest.main()
