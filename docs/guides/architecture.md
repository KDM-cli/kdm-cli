# How KDM Works: Architecture & Internals

**KDM (`kdm-cli`)** is a terminal-first Kubernetes and Docker diagnostic tool built as a **TypeScript / Node.js CLI and Ink React TUI** paired with a **Python + Ollama multi-agent council**, **deterministic rule engine**, **declarative cluster tools**, and **JSON-RPC MCP / HTTP automation servers**.

This document explains how KDM's subsystems fit together from CLI invocation to diagnosis, codebase investigation, and human-gated remediation. For exact CLI flags, slash commands, and keyboard shortcuts, see [commands.md](commands.md).

---

## System Overview

```mermaid
flowchart TD
    Entry["bin/kdm.js -> src/index.ts -> src/commands/root.ts"]
    Entry -->|"No args (TTY)"| InitUI["InitialDashboard (React Ink)"]
    Entry -->|"No args (Non-TTY / CI)"| ProbeOut["Runtime Probes + Help Output"]
    Entry -->|"kdm copilot"| Copilot["CopilotShell (4-Tab TUI + Slash Commands)"]
    Entry -->|"kdm analyze"| Analysis["Analysis Engine (src/analysis/analysis.ts)"]
    Entry -->|"kdm serve --mcp"| MCP["MCP Server (JSON-RPC 2.0 stdio)"]
    Entry -->|"kdm serve --http"| HTTP["HTTP Server (127.0.0.1:8080)"]
    Entry -->|"show / health / watch / logs / ..."| Dashboards["TUI & CLI Subcommands"]

    Analysis --> Analyzers["Analyzer Registry (24 Built-in + 3 Integrations + Custom)"]
    Analyzers --> K8sAPI["Kubernetes API (@kubernetes/client-node)"]
    Analysis --> Cache["FileCacheProvider (src/cache/)"]

    Analysis --> Ladder{"Diagnostic Reasoning"}
    Ladder -->|"--multi-agent & probes OK"| Bridge["Python Bridge (src/agent/python-bridge.ts)"]
    Bridge -->|"NDJSON stdout"| Council["agents/council.py -> Ollama"]
    Ladder -->|"Fallback Tier 2"| Rules["Deterministic Rule Engine (src/rules/)"]
    Ladder -->|"Fallback Tier 3 / Single-AI"| AIFactory["AI Client Factory (src/ai/factory.ts)"]
    Ladder -->|"Fallback Tier 4"| RawSummary["Raw K8s Event/Log Summary"]

    AIFactory --> Gemini["GoogleGenAIClient + GeminiSession (@google/genai)"]
    AIFactory --> Cloud["14 Configured AI Providers (OpenAI, Anthropic, Ollama, Bedrock, Vertex, ...)"]

    Copilot --> ToolReg["Declarative ToolRegistry (13 K8s & Docker Tools)"]
    ToolReg -->|"read_only"| K8sAPI
    ToolReg -->|"read_only"| Docker["Docker API (dockerode / docker CLI)"]
    ToolReg -->|"mutating"| Safety["SafetyPrompt Gate ([y/N] Confirmation)"]
    Safety --> Exec["RemediationExecutor (execFile + Audit Trail)"]

    AgentReg["AgentRegistry + AgentTool (delegate_to_agent)"] --> Investigator["CodebaseInvestigatorAgent (YAML Diffs, -Xmx, Secret Keys)"]
```

---

## Entrypoint & Runtime Dispatch

1. **CLI Initialization (`bin/kdm.js` -> `src/index.ts` -> `src/commands/root.ts`)**:
   - Registers 12 top-level commands (`show`, `health`, `watch`, `logs`, `config`, `analyze`, `filters`, `auth`, `cache`, `serve`, `custom-analyzer`, `copilot`) along with integration analyzer registration (`registerIntegrations()`).
2. **Zero-Argument Behavior**:
   - **Interactive TTY (`process.stdout.isTTY`)**: Launches `InitialDashboard` (`src/ui/InitialDashboard.tsx`), providing direct navigation into `show`, `health`, `watch`, `logs`, `copilot`, `filters`, `auth`, `cache`, and `custom-analyzer`.
   - **Non-TTY / Piped / CI**: Probes local Docker, Kubernetes (`@kubernetes/client-node`), and Minikube availability, prints status badges + summary, displays help, and exits `0` (if at least one runtime is reachable) or `1`.
3. **Interactive Copilot Guard (`src/commands/copilot.tsx`)**:
   - `kdm copilot [resource]` (aliases `agent`, `chat`) explicitly rejects non-TTY terminals or CI environments (`CI` truthy or `GITHUB_ACTIONS=true`) so terminal input hooks are never hung in automated pipelines.

---

## Diagnostic Analysis Pipeline (`src/analysis/analysis.ts`)

When you run `kdm analyze` (either directly in CLI/JSON mode or via interactive Ink `AnalyzeDashboard`), KDM executes the following pipeline:

### 1. Filter & Target Resolution
- **Filters**: Resolved in order of priority: `-f / --filter` CLI flags → saved `activeFilters` in config → `DEFAULT_FILTERS` (`Pod`, `Deployment`, `Service`, `PersistentVolumeClaim`, `Node`).
- **Target Resource (`[resource]`)**: Passing `kind/name` narrows analysis to that resource type and filters results to `name`; passing `name` matches resources by name across active filters.
- **Namespace & Selector**: `-n / --namespace`, `-L / --selector`, `--kubeconfig`, and `--kubecontext` scope Kubernetes API calls.

### 2. Concurrent Analyzer Execution
- Resolved analyzers from `src/analyzers/index.ts` execute in bounded concurrency batches controlled by `-m / --max-concurrency` (default `10`, clamped to `1..100`).
- **Built-in Kubernetes Analyzers (24)**:
  - Core (5): `Pod`, `Deployment`, `Service`, `PersistentVolumeClaim`, `Node`
  - Expanded (19): `ReplicaSet`, `StatefulSet`, `DaemonSet`, `Job`, `CronJob`, `Ingress`, `ConfigMap`, `HorizontalPodAutoscaler`, `PodDisruptionBudget`, `NetworkPolicy`, `Events`, `Logs`, `Security`, `Storage`, `GatewayClass`, `Gateway`, `HTTPRoute`, `ValidatingWebhookConfiguration`, `MutatingWebhookConfiguration`
- **Integration Analyzers (3)** (`src/integrations/integrations.ts`): `KEDA` (`scaledobjects`), `Kyverno` (`clusterpolicies`), and `Prometheus` (`servicemonitors`).
- **Custom Analyzers**: User-registered external commands (`--command`) or HTTP endpoints (`--url`) managed via `kdm custom-analyzer`.

### 3. Caching & Anonymization
- Unless `--no-cache` is passed, `FileCacheProvider` (`src/cache/file-cache.ts`) caches AI explanations keyed by anonymized problem signatures so repeated failures do not incur redundant model calls.
- Passing `-a / --anonymize` redacts cluster-identifying names (`anonymize` / `deanonymize` in `src/utils/text.ts`) before prompts leave the local machine.

### 4. Graceful Degradation Ladder (`--multi-agent`)
When multi-agent analysis is enabled (`--multi-agent` flag, `KDM_MULTI_AGENT=true`, or `kdm config set multi_agent true`), KDM first runs parallel preflight probes (`src/analysis/probes.ts`):
- `isPythonAgentAvailable()` checks `python3` and packaged `agents/council.py` availability.
- `isOllamaAvailable()` sends an HTTP probe to the configured Ollama `baseUrl` (default `http://localhost:11434`, 1000ms timeout).

Results flow through a **4-tier Graceful Degradation Ladder** (`src/analysis/fallback.ts`):

```mermaid
flowchart LR
    T1["1. Python Multi-Agent Council<br/>(Ollama + specialist roles)"] -->|Timeout / Crash / Probe Fail| T2["2. Deterministic Rule Engine<br/>(src/rules/k8s-rules.ts)"]
    T2 -->|No deterministic match| T3["3. Legacy Cloud AI Client<br/>(--backend / default / openai)"]
    T3 -->|Unconfigured / API Error| T4["4. Raw Kubernetes Event/Log Summary<br/>(Always succeeds)"]
```

| Tier | Component | Requirements | Behavior |
| :--- | :--- | :--- | :--- |
| **1** | **Python Multi-Agent Council** (`agents/council.py`) | `python3`, `ollama>=0.4.0`, running Ollama server | Spawns Python subprocess (`DEFAULT_TIMEOUT_MS = 120000`, override with `--council-timeout` or `KDM_COUNCIL_TIMEOUT_MS`); streams NDJSON progress events to UI; synthesizes root cause, confidence score, and proposed patch. |
| **2** | **Deterministic Rule Engine** (`src/rules/engine.ts`, `k8s-rules.ts`) | None (offline) | Evaluates `OOMKilledRule`, `ImagePullRule`, `CrashLoopRule`, `ProbeFailureRule`, and `SchedulingRule` against failure evidence (`confidence >= 0.9`). Handles common Kubernetes outages instantaneously without any LLM. |
| **3** | **Legacy Cloud AI Client** (`src/ai/factory.ts`) | Configured provider or `-b` backend (skips local `ollama`) | Explains failure and suggests remediation using the selected LLM backend (falls back to `openai` provider lookup if configured). |
| **4** | **Raw Kubernetes Summary** (`formatRawKubernetesSummary`) | None (offline) | Emits structured Kubernetes failure text, container state, events, and logs directly so telemetry is never lost even when all AI services are offline. |

### 5. Audit Export (`--export-audit <path>`)
When `--export-audit <path>` is passed to `kdm analyze`, `exportIncidentAudit` (`src/utils/audit-exporter.ts`) writes a structured Markdown or JSON report while recursively redacting sensitive object keys matching `password`, `secret`, `key`, `token`, `auth`, or `bearer` as well as inline Bearer tokens, PEM blocks, and `key=value` secrets (`[REDACTED]`).

---

## Multi-Agent Council & Bridge (`agents/` & `src/agent/`)

### Specialist Roles & Model Routing
`config/agents.yaml` configures per-role local Ollama models resolved in priority order:
1. CLI flag `--model <model>`
2. Role mapping in `config/agents.yaml` (`runtime`, `config`, `resource`, `synthesizer`)
3. `models.default` in `config/agents.yaml` (`llama3.1`)

Default role specializations in `config/agents.yaml`:
- `runtime`: `llama3.1` — Pod/container lifecycle, crash loops, exit codes, and runtime events.
- `config`: `qwen2.5-coder` — Manifest syntax, env/Secret/ConfigMap wiring, and patch generation.
- `resource`: `llama3.1` — CPU/memory limits, scheduling constraints, and storage/PVC health.
- `synthesizer`: `llama3.1` — Correlates specialist findings into a unified `ConsensusDiagnosis`.

### Real-Time NDJSON Event Translation (`src/agent/event-translator.ts`)
While `agents/council.py` executes, it streams newline-delimited JSON (`agent_start`, `agent_progress`, `agent_tool_call`, `agent_tool_result`, `agent_complete`, `agent_failed`, `diagnosis_ready`, `error`) over stdout. `event-translator.ts` buffers chunked streams safely across packet boundaries, drops malformed lines silently, and translates both v4 and legacy event shapes into `SubagentProgress` and `AgentEvent` updates for the TUI.

### Subprocess Binary Trust Policy (CWE-426 Protection)
To prevent arbitrary script execution from untrusted working directories (CWE-426), `src/agent/python-bridge.ts` always resolves `agents/council.py` from the packaged KDM installation directory unless `KDM_ALLOW_LOCAL_AGENTS=1` / `true` or `NODE_ENV=development` is set.

---

## Agent Delegation & `CodebaseInvestigatorAgent` (`src/agent/`)

Beyond Python council subprocesses, KDM provides an in-process TypeScript agent subsystem (`src/agent/`):
- **`AgentRegistry` (`src/agent/registry.ts`)**: Stores typed `AgentDefinition` entries validated for non-empty names, Zod `inputSchema` / `outputSchema`, and executable `run()`.
- **`AgentTool` (`src/agent/agent-tool.ts`)**: Exposes `delegate_to_agent` as a declarative tool (`safetyLevel: 'read_only'`, `riskLevel: 'low'`) with recursion protection (`default maxDepth = 2`) and workspace `cwd` propagation via `AgentContext`.
- **`CodebaseInvestigatorAgent` (`src/agent/investigator.ts`)**: Correlates live cluster symptoms with local repository code and Kubernetes YAML manifests:
  - Walks local workspace files safely (skipping `node_modules`, `.git`, `dist`, `build`, `.next`, `.cache`, `.agents`, symlinks, and binary extensions) or accepts virtual `workspaceFiles` maps.
  - Detects **JVM heap vs. Kubernetes memory limit drift** by extracting `-Xmx` flags and comparing against Kubernetes SI (`M`, `G`) and IEC binary (`Mi`, `Gi`) limits via `parseMemoryBytes`.
  - Validates Deployment/Pod `secretKeyRef` references against observed live `secretKeys` in the namespace.
  - Generates unified diff patches (`diff` / `createTwoFilesPatch`) and structured `RelevantLocations` + `findings`.

---

## AI Provider Layer & Modern Gemini Support (`src/ai/`)

`src/ai/factory.ts` maps 14 configured provider identifiers (and convenience aliases) onto 16 runtime client implementations:

| Provider Family | `kdm auth` Name | Runtime Aliases Supported by Factory | Notes |
| :--- | :--- | :--- | :--- |
| **Google GenAI (v4)** | `google-gemini` | `google-genai`, `googlegenai`, `gemini` -> `GoogleGenAIClient` | `@google/genai` SDK with `GeminiSession`, streaming thoughts, function declarations, and Zod structured JSON output |
| **Google Gemini (Legacy)** | `google-gemini` | `google-gemini`, `googlegemini` | Legacy `@google/generative-ai` wrapper |
| **Google Vertex AI** | `google-vertex` | `google-vertex`, `googlevertex`, `vertex` | Vertex AI client |
| **OpenAI** | `openai` | `openai` | Default fallback backend (`gpt-4o-mini` / user model) |
| **Anthropic** | `anthropic` | `anthropic` | Claude models |
| **Ollama** | `ollama` | `ollama` | Local HTTP model server (default `http://localhost:11434`) |
| **Azure OpenAI** | `azure-openai` | `azure-openai`, `azureopenai` | Azure OpenAI endpoints |
| **Amazon Bedrock** | `amazon-bedrock` | `amazon-bedrock`, `amazonbedrock`, `bedrock` | AWS Bedrock models |
| **Cohere** | `cohere` | `cohere` | Cohere Command models |
| **Hugging Face** | `huggingface` | `huggingface`, `hugging-face` | Hugging Face Inference |
| **Groq** | `groq` | `groq` | Groq LPU inference |
| **IBM watsonx** | `ibm-watsonx` | `ibm-watsonx`, `ibmwatsonx`, `watsonx` | watsonx.ai client |
| **OCI GenAI** | `oci-genai` | `oci-genai`, `ocigenai` | Oracle Cloud Generative AI |
| **Custom REST** | `customrest` | `customrest`, `custom-rest` | Custom OpenAI-compatible or custom HTTP endpoint |
| **No-op** | `noop` | `noop` | Disables LLM calls for offline/testing workflows |

`GoogleGenAIClient` resolves credentials from `config.password` or environment variables (`GEMINI_API_KEY`, `GOOGLE_GENAI_API_KEY`, `GOOGLE_API_KEY`). `GeminiSession` (`src/ai/gemini-session.ts`) preserves full candidate `Part` arrays across multi-turn function calls—including model `thought` parts and signatures required by thinking-enabled Gemini models—and converts Zod tool schemas automatically via `normalizeTools`.

---

## Declarative Tools & Safe Remediation (`src/tools/` & `src/remediation/`)

### Declarative Tool Registry (`src/tools/tool-registry.ts`, `src/tools/declarative-tool.ts`)
`defaultToolRegistry` registers 13 cluster tools validated by `zod`:

- **Kubernetes Tools (9, `src/tools/k8s-tools.ts`)**:
  - Read-only: `k8s_get_resources`, `k8s_describe_resource`, `k8s_get_logs`, `k8s_get_events`, `k8s_get_pod`, `k8s_list_pods`
  - Mutating (`high` risk / gated): `k8s_apply_manifest`, `k8s_delete_resource`, `k8s_apply_patch`
- **Docker Tools (4, `src/tools/docker-tools.ts`)**:
  - Read-only: `docker_list_containers`, `docker_inspect_container`, `docker_get_logs`
  - Mutating (`medium` risk / gated): `docker_restart_container`

Each tool defines a `zod` schema converted to a `@google/genai` `FunctionDeclaration` (`zodToGenAiSchema`), along with `safetyLevel` (`'read_only'` | `'mutating'`) and `riskLevel` (`'low'` | `'medium'` | `'high'`).

### Human-in-the-Loop Remediation Safety
1. **Mutation Gate**: Before running any `mutating` tool, `ToolRegistry.execute` invokes `context.approveMutation` (unless `dryRun` is enabled) and fails closed if no approval callback authorizes the action.
2. **Interactive Safety Prompt (`src/remediation/safety-prompt.ts`)**: Renders an Ink `SafetyPrompt` displaying the proposed action, color-coded risk badge, exact command, and unified `+`/`-` diff preview. Execution requires an explicit `y` / `Y` keypress; `Enter`, `n`, or any other key aborts.
3. **Parameterized Execution (`src/remediation/executor.ts`)**: Runs approved commands via `child_process.execFile` (no shell interpolation), enforces a 30-second default timeout, suggests rollback commands, and appends immutable `RemediationAuditRecord` entries to `RemediationAuditTrail`.

---

## Copilot Shell & Interactive TUIs (`src/ui/`)

- **`CopilotShell` (`src/ui/CopilotShell.tsx`)**: Launched by `kdm copilot [resource]` or by pressing `t` on a workload in `WatchDashboard`:
  - **4 Tabs**: `Monitor` (`Alt+1`), `Agents` (`Alt+2`), `Diffs` (`Alt+3`), `Settings` (`Alt+4`).
  - **Slash Commands**: `/pods`, `/containers`, `/watch`, `/analyze`, `/investigate`, `/diff`, `/health`, `/help`, `/clear`, `/quit`, `/exit` call live Kubernetes/Docker collectors and codebase analysis directly in the conversation stream.
  - **Draft Preservation**: Unsent composer input survives switching across tabs.
- **Standalone Dashboards**: Dedicated Ink workspaces for `show`, `health`, `watch`, `logs`, `analyze`, `filters`, `auth`, `cache`, `custom-analyzer`, and `serve`.

---

## HTTP & MCP Servers (`src/server/`)

`kdm serve` exposes diagnostics for scripts, CI, webhooks, and external AI coding agents:

1. **HTTP API (`src/server/server.ts`, `--http`)**:
   - Binds strictly to `127.0.0.1` (default port `8080`).
   - Enforces a 1 MB JSON request body limit on `POST /analyze`.
   - Masks provider credentials/passwords as `****` in `GET /config`.
2. **MCP Server (`src/server/mcp.ts`, `--mcp`)**:
   - Speaks JSON-RPC 2.0 over `stdin`/`stdout` (`protocolVersion: "2024-11-05"`).
   - Advertises 4 read-only cluster diagnostic tools: `analyze_cluster`, `list_filters`, `get_cluster_health`, and `get_resource_issues`.

---

## Configuration, Notifications, & Storage

- **Persistent Store (`src/config/store.ts`, `src/config/schema.ts`, `src/config/migration.ts`)**: Managed by `conf` (`projectName: 'kdm-cli'`). Stores AI providers (`ai`), active filters (`activeFilters`), Kubernetes context settings (`kubernetes`), cache config (`cache`), output defaults (`output`), alert settings (`notifications`), integration toggles (`integrations`), `customAnalyzers`, and `multi_agent`.
- **Notifications (`src/utils/config.ts` & alert dispatcher)**: Supports `discord` webhooks and `email` SMTP (`nodemailer`) with configurable `alert_cooldown` (seconds). **SMTP passwords are never persisted to config** and must be passed at runtime via `KDM_SMTP_PASSWORD`.
