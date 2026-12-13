"""Versioned incident transport. All reads address retained Node-side evidence."""
from __future__ import annotations

import asyncio
import json
import sys
import threading
import uuid
from datetime import datetime, timezone

from agents.core.evidence import CollectionStatus, EvidenceBundle, EvidenceItem, Target
from agents.core.store import EvidenceStore
from agents.synthesis.consensus import BestSolution, ConsensusDiagnosis

MAX_FRAME = 2 * 1024 * 1024


def read_frame():
    line = sys.stdin.buffer.readline(MAX_FRAME + 2)
    if not line.endswith(b"\n") or len(line) > MAX_FRAME + 1:
        raise ValueError("Incomplete or oversized council frame")
    return json.loads(line)


class EvidenceBroker:
    def __init__(self, start):
        self.correlation = {key: start[key] for key in ("sessionId", "incidentId")}
        self.ids = set(start["evidenceIds"])
        self.remaining = min(8, start["budgets"]["maxCalls"])
        self.lock = threading.Lock()
        self.output_lock = threading.Lock()

    def send(self, kind, **fields):
        with self.output_lock:
            print(json.dumps(dict(type=kind, **self.correlation, **fields)), flush=True)

    def progress(self, event, role, **fields):
        self.send("progress", progress=dict(event=event, role=role, timestamp=datetime.now(timezone.utc).isoformat(), **fields))

    def read(self, ids):
        with self.lock:
            if self.remaining <= 0 or not isinstance(ids, list) or not set(ids) <= self.ids:
                raise ValueError("Read outside incident evidence budget")
            self.remaining -= 1
            call_id = uuid.uuid4().hex
            self.send("tool_request", tool="read_evidence", ids=ids, callId=call_id)
            reply = read_frame()
            expected = dict(self.correlation, type="tool_result", callId=call_id)
            if any(reply.get(k) != v for k, v in expected.items()):
                raise ValueError("Uncorrelated evidence response")
            rows = reply["observations"]
            if [r["id"] for r in rows] != ids:
                raise ValueError("Unexpected evidence IDs")
            return rows

    async def execute(self, name, **args):
        if name != "read_evidence" or set(args) != {"ids"}:
            raise ValueError("Unsupported evidence request")
        return self.read(args["ids"])


def project(start, rows):
    containers = {finding.get("container") for finding in start["findings"]}
    target = dict(start["target"])
    if len(containers) == 1:
        target["container_name"] = next(iter(containers))
    bundle = EvidenceBundle(Target.from_dict(target))
    aliases = {}
    for row in rows:
        status = {"available": CollectionStatus.AVAILABLE, "timeout": CollectionStatus.TIMEOUT,
                  "forbidden": CollectionStatus.PERMISSION_DENIED}.get(row["outcome"], CollectionStatus.UNAVAILABLE)
        def add(key, data):
            bundle.add(EvidenceItem(key, row["source"], status, row["timestamp"], data))
            aliases[key] = row["id"]
        value = row["value"]
        add(row["id"], value)
        if (row["source"] == "items" and row["kind"] == bundle.target.workload_kind
                and row["name"] == bundle.target.workload_name and row["namespace"] == bundle.target.namespace):
            if row["kind"] == "Pod" and "status.containerStatuses" in value:
                statuses = value["status.containerStatuses"]
                if bundle.target.container_name:
                    statuses = [cs for cs in statuses if cs.get("name") == bundle.target.container_name]
                add("ev.pod.container.status", statuses)
            if row["kind"] == "Pod" and "status.phase" in value:
                add("ev.pod.status", {"phase": value["status.phase"]})
    return bundle, aliases


def investigate(council, bundle, broker, start):
    from agents.orchestration import AgentOrchestrator, ProgressiveInvestigationLoop
    from agents.specialists import RuntimeLogAgent, ConfigDependencyAgent, ClusterResourceAgent
    from agents.synthesis.investigator import LeadInvestigatorAgent
    from agents.validation.validator import CrossAgentValidator

    # A model probe is meaningful only after the deterministic stage has declined.
    client = council.client
    client.list()
    store = EvidenceStore()
    manifest = json.dumps({"findings": start["findings"], "evidenceIds": start["evidenceIds"],
                           "coverage": start["coverage"]})

    class Investigation:
        def __init__(self, cls):
            self.role = cls.role
            self.agent = cls(client, council.resolve_model(self.role))
            projection = self.agent.build_prompt
            self.agent.build_prompt = lambda facts: (projection(facts) + "\nIncident: " + manifest
                + '\nRead retained facts using read_evidence with {"ids":[...]}. Cite observation IDs.')

        def run_investigation(self, facts):
            loop = ProgressiveInvestigationLoop(broker, store, min(2, start["budgets"]["maxTurns"]))
            broker.progress("agent_start", self.role, message="Reviewing incident evidence")
            return asyncio.run(loop.run_agent_loop(self.agent, facts))

    workers = [Investigation(cls) for cls in (RuntimeLogAgent, ConfigDependencyAgent, ClusterResourceAgent)]
    timeout = min(25, start["budgets"]["timeoutMs"] / 1000)
    results = asyncio.run(AgentOrchestrator(workers, timeout_seconds=timeout).run_all(bundle))
    findings = []
    reports = []
    for result in results:
        report = result.get("result") or {}
        role = result["role"]
        cited = [item for item in report.get("evidence", []) if isinstance(item, str) and item in broker.ids]
        if cited:
            broker.progress("agent_complete", role, summary="Evidence-linked report received")
            reports.append(dict(report, evidence=cited))
        else:
            broker.progress("agent_failed", role, error="No evidence-linked report")
        findings.append(dict(role=role, agentName=role, icon="", status="completed" if cited else "failed",
                             statusText=report.get("summary") or "Specialist evidence unavailable", evidence=cited))
    solution = BestSolution("Review the cited observations", ["Collect the missing evidence before changing the workload."])
    if not reports:
        raise ValueError("No evidence-backed specialist report")
    broker.progress("agent_start", "synthesizer", message="Evaluating competing hypotheses")
    hypotheses = LeadInvestigatorAgent(client, council.resolve_model("synthesizer")).formulate_hypotheses(reports)
    for hypothesis, validation in CrossAgentValidator().validate_hypotheses(hypotheses, bundle):
        citations = [item for item in hypothesis.supporting_evidence if item in broker.ids]
        if validation.approved and citations:
            confidence = "medium" if (len(reports) == 3 and start["coverage"] == "complete"
                                      and validation.confidence_score >= 0.6
                                      and all(r.get("confidence") != "low" for r in reports)) else "low"
            broker.progress("agent_complete", "synthesizer", summary="Hypothesis checked against retained evidence")
            return ConsensusDiagnosis("Hypothesis: " + hypothesis.description, confidence, findings, solution, citations)
    raise ValueError("No supported hypothesis")


def serve(council_class):
    start = read_frame()
    if start.get("schemaVersion") != "kdm.council/v1" or start.get("type") != "start":
        raise ValueError("Unsupported council protocol")
    for key in ("sessionId", "incidentId"):
        if not isinstance(start.get(key), str) or not 0 < len(start[key]) <= 256:
            raise ValueError("Missing council correlation ID")
    target = start["target"]
    if not all(isinstance(target.get(k), str) for k in ("workload_name", "workload_kind", "namespace")):
        raise ValueError("Invalid council target")
    ids = start["evidenceIds"]
    if not isinstance(ids, list) or not all(isinstance(key, str) for key in ids) or len(ids) != len(set(ids)):
        raise ValueError("Invalid evidence manifest")
    if not isinstance(start["findings"], list) or not start["findings"]:
        raise ValueError("Missing incident findings")
    for finding in start["findings"]:
        if not isinstance(finding.get("text"), str) or not set(finding["evidenceIds"]) <= set(ids):
            raise ValueError("Invalid incident finding")
    budgets = start["budgets"]
    if not all(type(budgets.get(k)) is int and budgets[k] > 0 for k in ("maxCalls", "maxTurns", "timeoutMs")):
        raise ValueError("Invalid council budget")
    broker = EvidenceBroker(start)
    try:
        run_incident(council_class, start, broker)
    except (ImportError, OSError, ValueError, KeyError, TypeError, RuntimeError):
        broker.send("error", message="Council investigation unavailable")


def run_incident(council_class, start, broker):
    rows = broker.read(start["evidenceIds"])
    bundle, aliases = project(start, rows)
    council = council_class(model=start.get("model"), base_url=start["baseUrl"])
    def applies(match):
        # A conclusive symptom must account for every finding on the result.
        # Delegate mixed incidents to the specialists with all original findings.
        reasons = {"rule.kubernetes.oom_killed": ("oomkilled",),
                   "rule.kubernetes.image_pull": ("imagepullbackoff", "errimagepull"),
                   "rule.kubernetes.crashloop_backoff": ("crashloopbackoff",)}
        tokens = reasons.get(match.rule_id, ())
        rows = start["findings"]
        return (bool(rows) and len({f.get("container") for f in rows}) == 1
                and all(any(token in f["text"].lower() for token in tokens) for f in rows))

    diagnosis = council.diagnose(bundle, applies=applies,
                                 investigate=lambda facts: investigate(council, facts, broker, start))
    diagnosis.evidence_citations = [aliases[key] for key in diagnosis.evidence_citations if key in aliases]
    if start["coverage"] != "complete":
        diagnosis.confidence = "low"
    broker.send("complete", consensus=diagnosis.to_dict())
