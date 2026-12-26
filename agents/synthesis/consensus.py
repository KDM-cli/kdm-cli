"""
Consensus Diagnosis Schema & Generator — KDM v4.0.0
====================================================
Synthesizes the final Consensus Diagnosis and confidence scoring combining
verified top hypotheses, specialist findings, evidence citations, and
recommended remediation into a standardized serializable object.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import math
import os
import re
import sys
from typing import Any, Dict, List, Optional, Tuple

_AGENTS_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if _AGENTS_DIR not in sys.path:
    sys.path.insert(0, _AGENTS_DIR)

try:
    from agents.synthesis.hypotheses import Hypothesis
except ImportError:
    try:
        from synthesis.hypotheses import Hypothesis  # type: ignore[no-redef]
    except ImportError:
        Hypothesis = None  # type: ignore[assignment,misc]

CONFIDENCE_HIGH: str = "high"
CONFIDENCE_MEDIUM: str = "medium"
CONFIDENCE_LOW: str = "low"
VALID_CONFIDENCE_LEVELS: Tuple[str, ...] = (
    CONFIDENCE_HIGH,
    CONFIDENCE_MEDIUM,
    CONFIDENCE_LOW,
)
VALID_RISK_LEVELS: Tuple[str, ...] = ("low", "medium", "high")


def _parse_score_float(score: Any) -> Optional[float]:
    """Extract a finite float value from numeric or string inputs."""
    try:
        val = float(score)
        return val if math.isfinite(val) else None
    except (ValueError, TypeError):
        return None


def _score_to_tier(val: float) -> str:
    """Map a finite float score to a categorical confidence tier."""
    if val >= 0.8:
        return CONFIDENCE_HIGH
    if val >= 0.5:
        return CONFIDENCE_MEDIUM
    return CONFIDENCE_LOW


def map_confidence_score(score: Any) -> str:
    """Map a numerical confidence score or tier string to a standardized tier.

    Threshold mapping:
      - score >= 0.8 -> 'high'
      - score >= 0.5 -> 'medium'
      - score < 0.5  -> 'low'

    :param score: Numeric score, tier string, or None.
    :return: Standardized confidence tier ('high', 'medium', or 'low').
    """
    if isinstance(score, str) and score.strip().lower() in VALID_CONFIDENCE_LEVELS:
        return score.strip().lower()

    val = _parse_score_float(score)
    return _score_to_tier(val) if val is not None else CONFIDENCE_LOW


def normalize_risk_level(risk: Any) -> str:
    """Normalize and validate a remediation risk level string.

    :param risk: Raw risk level value.
    :return: Normalized risk string ('low', 'medium', or 'high').
    """
    if isinstance(risk, str) and risk.strip().lower() in VALID_RISK_LEVELS:
        return risk.strip().lower()
    return "low"


def _sanitize_steps(raw_steps: Any) -> List[str]:
    """Sanitize steps into a non-empty list of string instructions."""
    candidates = raw_steps if isinstance(raw_steps, list) else [raw_steps]
    cleaned = [str(s).strip() for s in candidates if s and str(s).strip()]
    return cleaned if cleaned else ["Review workload status and logs."]


@dataclass
class BestSolution:
    """Remediation solution recommendation synthesized for the incident.

    Attributes:
        action_title: Human-readable headline action for remediation.
        steps: Step-by-step remediation commands and instructions.
        command_to_run: Optional single CLI command or manifest command to execute.
        risk_level: Estimated operational risk ('low', 'medium', 'high').
    """

    action_title: str
    steps: List[str]
    command_to_run: Optional[str] = None
    risk_level: str = "low"

    def __post_init__(self) -> None:
        """Validate, sanitize, and format solution fields."""
        title = str(self.action_title or "").strip()
        self.action_title = title if title else "Apply Recommended Fix"
        self.steps = _sanitize_steps(self.steps)
        cmd = str(self.command_to_run).strip() if self.command_to_run else None
        self.command_to_run = cmd if cmd else None
        self.risk_level = normalize_risk_level(self.risk_level)

    def to_dict(self) -> Dict[str, Any]:
        """Convert BestSolution to a camelCase dictionary for Node/TypeScript compatibility.

        :return: CamelCase dictionary matching src/agent/types.ts BestSolution.
        """
        return {
            "actionTitle": self.action_title,
            "steps": list(self.steps),
            "commandToRun": self.command_to_run,
            "riskLevel": self.risk_level,
        }

    def __getitem__(self, key: str) -> Any:
        """Provide dictionary-like access to camelCase and snake_case properties."""
        d = self.to_dict()
        if key in d:
            return d[key]
        snake = re.sub(r"(?<!^)(?=[A-Z])", "_", key).lower()
        if hasattr(self, snake):
            return getattr(self, snake)
        raise KeyError(key)

    def get(self, key: str, default: Any = None) -> Any:
        """Safe retrieval for dictionary-style key queries."""
        try:
            return self[key]
        except KeyError:
            return default

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> BestSolution:
        """Construct BestSolution from either camelCase or snake_case dictionary.

        :param data: Dictionary containing solution fields.
        :return: Validated BestSolution dataclass instance.
        """
        if not isinstance(data, dict):
            return cls(
                action_title="Apply Recommended Fix",
                steps=["Review workload status and logs."],
            )

        title = data.get("actionTitle") or data.get("action_title")
        raw_steps = data.get("steps", [])
        cmd = data.get("commandToRun", data.get("command_to_run"))
        risk = data.get("riskLevel", data.get("risk_level"))

        return cls(
            action_title=str(title or "Apply Recommended Fix"),
            steps=list(raw_steps) if isinstance(raw_steps, list) else [str(raw_steps)],
            command_to_run=cmd,
            risk_level=str(risk or "low"),
        )


def _resolve_solution_instance(solution: Any) -> BestSolution:
    """Normalize input into a validated BestSolution instance."""
    if isinstance(solution, BestSolution):
        return solution
    if isinstance(solution, dict):
        return BestSolution.from_dict(solution)
    return BestSolution(
        action_title="Apply Recommended Fix",
        steps=["Review workload status and logs."],
    )


@dataclass
class ConsensusDiagnosis:
    """Standardized multi-agent consensus diagnosis for workload failures.

    Complies with the Node.js TypeScript interface in src/agent/types.ts.

    Attributes:
        root_cause: Primary identified root cause of the incident.
        confidence: Categorical confidence level ('high', 'medium', 'low').
        findings: Specialist agent findings contributing to the conclusion.
        best_solution: Synthesized best remediation solution.
        evidence_citations: Canonical evidence keys cited in support.
    """

    root_cause: str
    confidence: str
    findings: List[Dict[str, Any]]
    best_solution: BestSolution
    evidence_citations: List[str] = field(default_factory=list)

    def __post_init__(self) -> None:
        """Validate and normalize fields upon initialization."""
        cause = str(self.root_cause or "").strip()
        self.root_cause = (
            cause if cause else "Root cause identified from agent consensus."
        )
        self.confidence = map_confidence_score(self.confidence)
        self.findings = list(self.findings) if isinstance(self.findings, list) else []
        self.best_solution = _resolve_solution_instance(self.best_solution)
        self.evidence_citations = _dedup_citations(self.evidence_citations)

    def to_dict(self) -> Dict[str, Any]:
        """Convert ConsensusDiagnosis to a camelCase dictionary for Node/TypeScript compatibility.

        :return: CamelCase dictionary matching src/agent/types.ts ConsensusDiagnosis.
        """
        return {
            "rootCause": self.root_cause,
            "confidence": self.confidence,
            "findings": self.findings,
            "bestSolution": {
                "actionTitle": self.best_solution.action_title,
                "steps": list(self.best_solution.steps),
                "commandToRun": self.best_solution.command_to_run,
                "riskLevel": self.best_solution.risk_level,
            },
            "evidenceCitations": list(self.evidence_citations),
        }

    def __getitem__(self, key: str) -> Any:
        """Provide dictionary-like access to camelCase and snake_case properties."""
        d = self.to_dict()
        if key in d:
            return d[key]
        snake = re.sub(r"(?<!^)(?=[A-Z])", "_", key).lower()
        if hasattr(self, snake):
            return getattr(self, snake)
        raise KeyError(key)

    def get(self, key: str, default: Any = None) -> Any:
        """Safe retrieval for dictionary-style key queries."""
        try:
            return self[key]
        except KeyError:
            return default

    @classmethod
    def from_rule_match(
        cls, match: Any, target_name: str = "", target: Any = None
    ) -> ConsensusDiagnosis:
        """Construct a validated ConsensusDiagnosis from a deterministic RuleMatch."""
        return ConsensusGenerator.generate(
            hypothesis=match,
            target_name=target_name,
            evidence_citations=getattr(match, "evidence_ids", None),
            workload=_Workload(
                name=target.workload_name or "",
                kind=target.workload_kind or "",
                namespace=target.namespace or "",
                container=target.container_name or "",
            ) if target is not None else None,
        )

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> ConsensusDiagnosis:
        """Construct ConsensusDiagnosis from either camelCase or snake_case dictionary.

        :param data: Dictionary containing diagnosis fields.
        :return: Validated ConsensusDiagnosis dataclass instance.
        """
        if not isinstance(data, dict):
            return cls(
                root_cause="Root cause identified from agent consensus.",
                confidence=CONFIDENCE_LOW,
                findings=[],
                best_solution=BestSolution(
                    "Apply Recommended Fix", ["Review workload logs."]
                ),
                evidence_citations=[],
            )

        cause = data.get("rootCause") or data.get("root_cause")
        conf = data.get("confidence", CONFIDENCE_LOW)
        findings = data.get("findings", [])
        solution_data = data.get("bestSolution") or data.get("best_solution")
        citations = data.get("evidenceCitations") or data.get("evidence_citations")

        return cls(
            root_cause=str(cause or "Root cause identified from agent consensus."),
            confidence=str(conf),
            findings=list(findings) if isinstance(findings, list) else [],
            best_solution=_resolve_solution_instance(solution_data),
            evidence_citations=list(citations) if isinstance(citations, list) else [],
        )


@dataclass(frozen=True)
class _Workload:
    """Identity used to write kubectl commands that work when pasted."""

    name: str = ""
    kind: str = ""
    namespace: str = ""
    container: str = ""

    @property
    def scope(self) -> str:
        return f" -n {self.namespace}" if self.namespace else ""

    @property
    def is_pod(self) -> bool:
        return self.kind.lower() in ("", "pod")

    def describe(self) -> str:
        """Describe the workload, or the namespace's Pods when its name is unknown."""
        if not _RESOURCE_NAME.fullmatch(self.name):
            return "kubectl describe pods" + self.scope
        return f"kubectl describe {'pod' if self.is_pod else self.kind.lower()} {self.name}{self.scope}"

    def previous_logs(self) -> str:
        """Read the crashed container's log. Controllers resolve to one of their Pods."""
        ref = (self.name or "<pod>") if self.is_pod else f"{self.kind.lower()}/{self.name}"
        return f"kubectl logs {ref}{f' -c {self.container}' if self.container else ''}{self.scope} --previous"


_RESOURCE_NAME = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9_.\-]*[A-Za-z0-9])?")


def _build_oom_remediation(target: str, workload: _Workload = _Workload()) -> BestSolution:
    """Build remediation solution for out-of-memory container events."""
    name = target or "workload"
    return BestSolution(
        action_title=f"Investigate memory pressure for {name}",
        steps=["Inspect memory usage near termination.", "Compare it with configured limits and node pressure."],
        risk_level="low",
    )


def _build_secret_remediation(target: str, workload: _Workload = _Workload()) -> BestSolution:
    """Build remediation solution for missing Secret dependencies."""
    name = target or "app-secret"
    return BestSolution(
        action_title=f"Create Missing Secret '{name}'",
        steps=[
            "Inspect available namespace secrets with 'kubectl get secrets'.",
            f"Create the required secret: kubectl create secret generic {name} --from-literal=key=value",
            "Verify workload volume mount or secretKeyRef binds successfully.",
        ],
        command_to_run=f"kubectl create secret generic {name} --from-literal=key=value",
        risk_level="low",
    )


def _build_configmap_remediation(target: str, workload: _Workload = _Workload()) -> BestSolution:
    """Build remediation solution for missing ConfigMap dependencies."""
    name = target or "app-config"
    return BestSolution(
        action_title=f"Create Missing ConfigMap '{name}'",
        steps=[
            "Inspect available namespace ConfigMaps with 'kubectl get configmaps'.",
            f"Create the required ConfigMap: kubectl create configmap {name} --from-literal=KEY=VALUE",
            "Workload pod will automatically bind once the ConfigMap is present.",
        ],
        command_to_run=f"kubectl create configmap {name} --from-literal=KEY=VALUE",
        risk_level="low",
    )


def _build_image_remediation(_target: str, workload: _Workload = _Workload()) -> BestSolution:
    """Build remediation solution for ImagePullBackOff / ErrImagePull errors."""
    return BestSolution(
        action_title="Correct Container Image Tag or Configure ImagePullSecrets",
        steps=[
            "Inspect the failing container's Image field and pull events in the affected Pod.",
            "Verify that the registry contains that repository and tag or digest.",
            "For authentication errors, check the Pod's imagePullSecrets and registry permissions.",
        ],
        command_to_run=workload.describe(),
        risk_level="low",
    )


def _build_resource_remediation(target: str, workload: _Workload = _Workload()) -> BestSolution:
    """Build remediation solution for node pressure and scheduling failures."""
    return BestSolution(
        action_title="Scale Node Pool Capacity or Reduce Workload Requests",
        steps=[
            "Inspect node resource allocation via 'kubectl top nodes' and 'kubectl describe nodes'.",
            "Reduce pod resource requests to allow scheduling on existing nodes.",
            "Scale the cluster node pool or trigger autoscaler expansion.",
        ],
        command_to_run="kubectl get nodes",
        risk_level="medium",
    )


def _build_crash_remediation(target: str, workload: _Workload = _Workload()) -> BestSolution:
    """Build remediation solution for application crashes and crashloopbackoff."""
    name = target or "container"
    return BestSolution(
        action_title=f"Inspect Application Crash Logs and Fix Startup Panic in {name}",
        steps=[
            f"Inspect previous execution crash logs: {workload.previous_logs()}",
            "Resolve application runtime panic, unhandled exception, or missing entrypoint dependency.",
            "Rebuild and redeploy patched container image.",
        ],
        command_to_run=workload.previous_logs(),
        risk_level="low",
    )


def _build_probe_remediation(target: str, workload: _Workload = _Workload()) -> BestSolution:
    """Build remediation solution for liveness and readiness probe failures."""
    name = target or "container"
    return BestSolution(
        action_title=f"Adjust Health Probe Thresholds or Fix Endpoint Failure for {name}",
        steps=[
            f"Inspect probe definitions: {workload.describe()}",
            "Check endpoint response times and application logs for HTTP 5xx errors or timeouts.",
            "Increase initialDelaySeconds or failureThreshold in pod specification to prevent premature kills.",
        ],
        command_to_run=workload.describe(),
        risk_level="low",
    )


def _build_default_remediation(target: str, workload: _Workload = _Workload()) -> BestSolution:
    """Build fallback diagnostic remediation solution."""
    return BestSolution(
        action_title="Inspect Workload Diagnostics and Events",
        steps=[
            "Review workload status and recent warning events using 'kubectl describe'.",
            "Inspect container standard output and error logs.",
            "Apply recommended configuration adjustment and redeploy.",
        ],
        command_to_run=workload.describe(),
        risk_level="low",
    )


# A rule match already names its cause. Never re-derive it from the wording.
_RULE_BUILDERS: Dict[str, Any] = {
    "rule.kubernetes.oom_killed": _build_oom_remediation,
    "rule.kubernetes.image_pull": _build_image_remediation,
    "rule.kubernetes.crashloop_backoff": _build_crash_remediation,
    "rule.kubernetes.probe_failure": _build_probe_remediation,
    "rule.kubernetes.failed_scheduling": _build_resource_remediation,
}


def _words(*terms: str) -> Any:
    """Match whole words, so "chatroom" is not OOM and "configmap-reload" is not a ConfigMap."""
    return re.compile(r"(?<![\w-])(?:" + "|".join(terms) + r")(?![\w-])")


_MISSING = re.compile(r"not found|missing|does(?: not|n't) exist|could(?: not|n't) find|no such")

# (cause pattern, whether the text must also say the object is missing, builder)
_REMEDIATION_BUILDERS: Tuple[Tuple[Any, bool, Any], ...] = (
    (_words("oom", "oomkilled", "oom-killed", "out of memory", "memory limit", "exit code:? 137", "137"), False, _build_oom_remediation),
    (_words("secrets?"), True, _build_secret_remediation),
    (_words("config ?maps?"), True, _build_configmap_remediation),
    (_words("imagepullbackoff", "errimagepull", "images?"), False, _build_image_remediation),
    (_words("crashloop", "crashloopbackoff", "panic", "panicked", "repeatedly crashed", "repeatedly crashing"), False, _build_crash_remediation),
    (_words("liveness", "readiness", "probes?", "unhealthy"), False, _build_probe_remediation),
    (_words("memorypressure", "insufficient memory", "insufficient cpu", "nodes?", "evicted"), False, _build_resource_remediation),
)


def _extract_target_name(cause_text: str, fallback_target: str) -> str:
    """Extract target resource name from explicit input or quoted substrings."""
    if fallback_target:
        return fallback_target
    match = re.search(r"['\"]([a-zA-Z0-9_\-\.]+)['\"]", str(cause_text or ""))
    return match.group(1) if match else ""


def _synthesize_remediation(
    cause_text: str, target: str = "", rule_id: str = "", workload: Optional[_Workload] = None
) -> BestSolution:
    """Select the remediation for a cause.

    :param cause_text: Diagnostic text or root cause description.
    :param target: Optional workload or resource name.
    :param rule_id: Identifier of the deterministic rule that matched, when there is one.
    :param workload: Optional workload identity for commands.
    :return: Concrete BestSolution instance.
    """
    resolved_target = _extract_target_name(cause_text, target)
    workload = workload or _Workload(name=resolved_target)
    builder = _RULE_BUILDERS.get(rule_id)
    if builder is not None:
        return builder(resolved_target, workload)
    # Quoted text is a resource name. Its words say nothing about the cause.
    lowered = re.sub(r"'[^']*'|\"[^\"]*\"", " ", str(cause_text or "")).lower()
    for pattern, needs_missing, candidate in _REMEDIATION_BUILDERS:
        if pattern.search(lowered) and (not needs_missing or _MISSING.search(lowered)):
            return candidate(resolved_target, workload)
    return _build_default_remediation(resolved_target, workload)


def _dedup_citations(sources: Any) -> List[str]:
    """De-duplicate citation string items preserving original order."""
    candidates = sources if isinstance(sources, (list, tuple, set)) else [sources]
    seen: set[str] = set()
    result: List[str] = []
    for s in candidates:
        cleaned = str(s).strip() if s else ""
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            result.append(cleaned)
    return result


def _extract_finding_evidence(findings: List[Dict[str, Any]]) -> List[str]:
    """Extract evidence items from findings without deep indentation nesting."""
    items: List[str] = []
    for f in findings:
        ev = f.get("evidence")
        if isinstance(ev, list):
            items.extend(ev)
    return items


def _collect_citations(
    explicit: Optional[List[str]],
    findings: List[Dict[str, Any]],
    hypothesis_evidence: Optional[List[str]],
) -> List[str]:
    """Aggregate unique citations preserving discovery order.

    :param explicit: Explicitly supplied citation strings.
    :param findings: Specialist findings containing evidence.
    :param hypothesis_evidence: Supporting evidence from the top hypothesis.
    :return: De-duplicated list of evidence citation strings.
    """
    if explicit:
        return _dedup_citations(explicit)

    sources = list(hypothesis_evidence or [])
    sources.extend(_extract_finding_evidence(findings))
    return _dedup_citations(sources)


def _parse_dict_hypothesis(
    data: Dict[str, Any],
) -> Tuple[str, Optional[float], List[str]]:
    """Extract hypothesis fields from dictionary structure."""
    desc = str(
        data.get("description")
        or data.get("root_cause")
        or data.get("rootCause")
        or "Root cause identified from agent consensus."
    )
    raw_prob = data.get("likelihood", data.get("confidence_score"))
    prob = _parse_score_float(raw_prob)
    ev = data.get("supporting_evidence", data.get("evidence", []))
    evidence_list = list(ev) if isinstance(ev, list) else []
    return (desc, prob, evidence_list)


def _parse_obj_hypothesis(hyp: Any) -> Tuple[str, Optional[float], List[str]]:
    """Extract hypothesis fields from object instance."""
    desc = str(
        getattr(hyp, "description", "Root cause identified from agent consensus.")
    )
    prob = _parse_score_float(getattr(hyp, "likelihood", None))
    ev = getattr(hyp, "supporting_evidence", [])
    evidence_list = list(ev) if isinstance(ev, list) else []
    return (desc, prob, evidence_list)


def _extract_hypothesis_text(hypothesis: Any) -> Tuple[str, Optional[float], List[str]]:
    """Extract description, likelihood, and supporting evidence from a hypothesis.

    :param hypothesis: Hypothesis instance, dict, RuleMatch, or string.
    :return: Tuple of (description, likelihood, supporting_evidence).
    """
    if hypothesis is None:
        return ("Root cause identified from agent consensus.", None, [])
    if isinstance(hypothesis, str):
        return (hypothesis.strip(), None, [])
    if isinstance(hypothesis, dict):
        return _parse_dict_hypothesis(hypothesis)
    if hasattr(hypothesis, "description"):
        return _parse_obj_hypothesis(hypothesis)
    if hasattr(hypothesis, "root_cause"):
        desc = getattr(hypothesis, "root_cause", "")
        prob = getattr(hypothesis, "confidence", None)
        ev = getattr(hypothesis, "evidence_ids", [])
        return (
            str(desc),
            _parse_score_float(prob),
            list(ev) if isinstance(ev, list) else [],
        )
    return (str(hypothesis), None, [])


def _resolve_confidence_tier(
    validation_result: Any,
    score: Optional[float],
    hyp_likelihood: Optional[float],
) -> str:
    """Determine the final confidence tier evaluating validation outcomes and scores.

    :param validation_result: Optional ValidationResult from cross-agent validator.
    :param score: Explicitly passed confidence score float.
    :param hyp_likelihood: Likelihood extracted from top hypothesis.
    :return: Standardized confidence tier ('high', 'medium', or 'low').
    """
    if validation_result is not None and not getattr(
        validation_result, "approved", True
    ):
        return CONFIDENCE_LOW

    val_score = (
        getattr(validation_result, "confidence_score", None)
        if validation_result is not None
        else None
    )
    effective_score = (
        val_score
        if val_score is not None
        else (score if score is not None else hyp_likelihood)
    )
    if effective_score is not None:
        return map_confidence_score(effective_score)

    return CONFIDENCE_HIGH


@dataclass
class ConsensusContext:
    """Optional context parameters for consensus diagnosis synthesis.

    Attributes:
        best_solution: Optional pre-constructed BestSolution or dictionary.
        evidence_citations: Optional explicit evidence identifiers.
        validation_result: Optional outcome from CrossAgentValidator.
        confidence_score: Optional override numerical confidence score.
        target_name: Optional target workload name for command formatting.
    """

    best_solution: Optional[Any] = None
    evidence_citations: Optional[List[str]] = None
    validation_result: Optional[Any] = None
    confidence_score: Optional[float] = None
    target_name: str = ""


def _resolve_generator_context(
    context: Optional[ConsensusContext], kwargs: Dict[str, Any]
) -> Tuple[Any, Optional[List[str]], Any, Optional[float], str]:
    """Extract options from ConsensusContext merged with kwargs."""
    ctx = context or ConsensusContext()
    sol = kwargs.get("best_solution", ctx.best_solution)
    cites = kwargs.get("evidence_citations", ctx.evidence_citations)
    val = kwargs.get("validation_result", ctx.validation_result)
    score = kwargs.get("confidence_score", ctx.confidence_score)
    target = kwargs.get("target_name", ctx.target_name)
    return (sol, cites, val, score, str(target or ""))


class ConsensusGenerator:
    """Engine that synthesizes specialist findings and top hypotheses into a ConsensusDiagnosis."""

    @classmethod
    def generate(
        cls,
        hypothesis: Optional[Any] = None,
        findings: Optional[List[Dict[str, Any]]] = None,
        context: Optional[ConsensusContext] = None,
        **kwargs: Any,
    ) -> ConsensusDiagnosis:
        """Synthesize a complete validated ConsensusDiagnosis object.

        :param hypothesis: Top hypothesis instance, dictionary, or description string.
        :param findings: Diagnostic reports from domain specialists.
        :param context: Optional ConsensusContext holding remediation and validation options.
        :param kwargs: Backward-compatible keyword arguments (best_solution, target_name, etc.).
        :return: Standardized ConsensusDiagnosis instance.
        """
        clean_findings = list(findings) if isinstance(findings, list) else []
        desc, hyp_likelihood, hyp_evidence = _extract_hypothesis_text(hypothesis)
        sol, cites, val, score, target = _resolve_generator_context(context, kwargs)

        confidence_tier = _resolve_confidence_tier(
            validation_result=val,
            score=score,
            hyp_likelihood=hyp_likelihood,
        )

        if sol is not None:
            solution = _resolve_solution_instance(sol)
        else:
            solution = _synthesize_remediation(
                desc,
                target=target,
                rule_id=str(getattr(hypothesis, "rule_id", "") or ""),
                workload=kwargs.get("workload"),
            )

        citations = _collect_citations(
            explicit=cites,
            findings=clean_findings,
            hypothesis_evidence=hyp_evidence,
        )

        return ConsensusDiagnosis(
            root_cause=desc,
            confidence=confidence_tier,
            findings=clean_findings,
            best_solution=solution,
            evidence_citations=citations,
        )


def generate_consensus_diagnosis(
    hypothesis: Optional[Any] = None,
    findings: Optional[List[Dict[str, Any]]] = None,
    context: Optional[ConsensusContext] = None,
    **kwargs: Any,
) -> ConsensusDiagnosis:
    """Convenience functional interface for generating a ConsensusDiagnosis.

    :param hypothesis: Top hypothesis instance, dictionary, or description string.
    :param findings: Diagnostic reports from domain specialists.
    :param context: Optional ConsensusContext holding remediation and validation options.
    :param kwargs: Backward-compatible keyword arguments (best_solution, target_name, etc.).
    :return: Standardized ConsensusDiagnosis instance.
    """
    return ConsensusGenerator.generate(
        hypothesis=hypothesis,
        findings=findings,
        context=context,
        **kwargs,
    )
