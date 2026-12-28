# KDM CLI Command Reference

`kdm` (`kdm-cli`) provides interactive terminal dashboards (React Ink), an AI diagnostic Copilot shell, batch/CI analyzers, local & cloud LLM authentication, notification alerts, HTTP & MCP automation servers, and multi-agent root-cause analysis.

For internal data flows, tool schemas, and the 4-tier graceful degradation ladder, see [Architecture & Internals](architecture.md).

---

## Global Behavior & Options

Running `kdm` with no arguments adapts to your environment:

- **Interactive TTY**: Launches `InitialDashboard` with unified menu navigation across `show`, `health`, `watch`, `logs`, `copilot`, `filters`, `auth`, `cache`, and `custom-analyzer`.
- **Non-TTY / Piped / CI**: Probes local Docker, Kubernetes (`@kubernetes/client-node`), and Minikube availability, prints live runtime connection badges, outputs CLI help, and exits `0` (if at least one runtime is reachable) or `1`.

```bash
kdm [options] [command]
```

| Global Option | Description |
| :--- | :--- |
| `-V, --version` | Output the CLI version number |
| `-h, --help` | Display help for command or run `kdm help [command]` |

---

## Commands Overview

| Command | Aliases | Purpose |
| :--- | :--- | :--- |
| `copilot [resource]` | `agent`, `chat` | Launch interactive AI Copilot terminal shell with live cluster & codebase slash commands |
| `analyze [resource]` | `analyse` | Analyze Kubernetes cluster failures (or target `kind/name` / `name`) with optional AI or `--multi-agent` |
| `show [target]` | — | Inspect Containers, Pods, Runners, Nodes, or Minikube in an interactive TUI or static CLI tables |
| `health <target>` | — | Monitor live CPU/RAM host health alongside Kubernetes pod & Docker container health |
| `watch` | — | Live-watch running Kubernetes pods and Docker containers with logs, restart, and Copilot handoff |
| `logs [name]` | — | Search, stream, and search-highlight pod or container logs |
| `filters` | `filter` | Manage active Kubernetes resource analyzers (`list`, `add`, `remove`, or interactive TUI) |
| `custom-analyzer` | — | Register and manage custom external shell-command or webhook analyzers |
| `auth` | — | Configure, update, list, or switch AI provider credentials (14 backends) |
| `cache` | — | Inspect, inspect by key, remove, or purge cached AI diagnosis entries |
| `config` | — | Configure alerts (Discord / Email SMTP), `multi_agent`, and CLI settings |
| `serve` | — | Launch the interactive HTTP dashboard, headless `--http` API, or `--mcp` stdio server |
| `update` | — | Update a global npm installation of KDM to the latest version |

---

## `kdm copilot [resource]`

Launch the 4-tab interactive Copilot workspace wired to live cluster collectors, declarative K8s/Docker tools, and `CodebaseInvestigatorAgent`.

```bash
kdm copilot [resource]
kdm agent [resource]
kdm chat [resource]
```

**Arguments & Options:**

| Argument / Option | Description | Default |
| :--- | :--- | :--- |
| `[resource]` | Initial workload scope, such as `Pod/api` | — |
| `-n, --namespace` | Namespace for Kubernetes diagnostics | Configured namespace |
| `--explain`, `--multi-agent` | Request provider or council explanation for a scan | Scan only |
| `--backend`, `--model`, `--anonymize` | Select the provider and model, or mask identities during diagnostics | Configured provider |
| `-t, --tab <number>` | Initial tab index (`1`: Monitor, `2`: Agents, `3`: Diffs, `4`: Settings) | `1` |

> **TTY Requirement:** `kdm copilot` requires an interactive terminal and refuses to start in CI or non-TTY environments (`CI` truthy or `GITHUB_ACTIONS=true`).

### Copilot Slash Commands

| Slash Command | Description |
| :--- | :--- |
| `/pods [-n <namespace>]` | Inspect live Kubernetes pods (optionally filtered to `-n <namespace>`) |
| `/containers` | List and inspect local Docker containers |
| `/watch` | View live workload monitoring snapshot |
| `/analyze [kind/name]` | Scan the selected workload and retain its report |
| `/ask <question>` | Ask about evidence in the current report |
| `/rescan` | Refresh the authorized checks and start a new report version |
| `/investigate` | Run `CodebaseInvestigatorAgent` to correlate cluster failures with local manifests/code |
| `/diff` | Review proposed remediation YAML diffs and patch previews |
| `/health` | Display Docker, Kubernetes, and system health snapshot |
| `/help` | Show available slash commands |
| `/clear` | Clear conversation history in the Copilot view |
| `/quit`, `/exit` | Exit Copilot shell |

### Copilot Keyboard Shortcuts

- `Alt+1` / `Alt+2` / `Alt+3` / `Alt+4`: Switch between **Monitor**, **Agents**, **Diffs**, and **Settings** tabs (draft input in the composer is preserved across tab switches).
- `1`–`4` / `q`: When viewing tabs `2`–`4`, bare `1`–`4` also switches tabs and `q` exits; on tab `1`, printable characters go into the composer.
- `Ctrl+C`: Exit Copilot from any tab.

---

## `kdm analyze [resource]`

Analyze cluster resources for failures and misconfigurations. In an interactive TTY with `-o text`, opens the interactive `AnalyzeDashboard`; with `-o json` or in non-TTY/CI environments, prints the structured report and exits.

```bash
kdm analyze [resource] [options]
kdm analyse [resource] [options]
```

**Arguments:**
- `[resource]` *(optional)*: Target a single resource (`kind/name`, e.g., `pod/api-0`, or `name`). Supplying `kind/name` automatically scopes the analyzer filter to `kind`.

**Options:**

| Flag | Description | Default |
| :--- | :--- | :--- |
| `-n, --namespace <namespace>` | Scope Kubernetes analysis to a single namespace | Configured namespace, otherwise all. Pass `""` for all |
| `-L, --selector <selector>` | Kubernetes label selector (e.g., `app=nginx,env=prod`) | — |
| `-f, --filter <filter>` | Analyzer name(s) to run (repeatable) | Saved `activeFilters` or 5 core filters |
| `--profile <name>` | Select `default`, `core`, `optional-crds` or `integrations` for this scan | Saved selection |
| `-o, --output <format>` | Output format: `text` or `json` | `text` |
| `-m, --max-concurrency <number>` | Max parallel analyzers (`1`–`100`) | `10` |
| `-s, --with-stat` | Include execution timing and analyzer statistics | `false` |
| `--with-doc` | Look up descriptions in the selected cluster OpenAPI schema | `false` |
| `--interactive` | Open follow-up after the report. Requires `--explain`, a TTY and text output | Off |
| `--exclusions <file>` | Load a JSON array of exclusion rules | Stored `exclusions` or none |
| `--kubeconfig <path>` | Path to custom kubeconfig file | System default kubeconfig |
| `--kubecontext <context>` | Kubernetes context name | Current context |
| `-e, --explain` | Use configured AI provider to explain issues and suggest fixes | `false` |
| `-b, --backend <backend>` | AI backend override (`openai`, `ollama`, `anthropic`, `google-gemini`, etc.) | Default configured backend |
| `--model <model>` | Specific model override (applied to `--multi-agent` / AI analysis) | Config / `agents.yaml` default |
| `-l, --language <lang>` | Output language for AI explanations | `english` |
| `-a, --anonymize` | Anonymize resource and namespace identifiers sent to AI backends | `false` |
| `-r, --custom-headers <headers>` | Extra HTTP headers formatted as `Key:Value,Key2:Value2` | — |
| `-c, --no-cache` | Bypass local diagnosis cache | Cache enabled |
| `--export-audit <path>` | Write redacted incident report (`.json` or Markdown) to file | — |
| `--multi-agent` | Run the Python and Ollama council with local rule or raw-summary fallback | Config `multi_agent` (`false`) |
| `--council-timeout <ms>` | Python Multi-Agent Council timeout in milliseconds | `120000` (or `KDM_COUNCIL_TIMEOUT_MS`) |

A profile applies to one invocation. Explicit filters take precedence, and a typed target always includes its own analyzer. Without either, a profile overrides saved `activeFilters` for the run. Omit the profile to resume the saved selection. Use `--profile default` to run the original five checks even when a different selection is saved.

Plain scans collect evidence. Use `--explain` to apply the stored engine preference, `--explain --backend <name>` to select a provider, or `--multi-agent` to request the council. To roll back an invocation, remove its overrides. For a binary downgrade, reinstall the previously deployed package version and retain existing configuration, audit exports and evidence. The baseline keeps the existing CLI/HTTP JSON fields alongside coverage, findings and evidence. Legacy Python callers can still submit the original one-shot payload. Explicit council scans use the versioned incident protocol and a shared wall-clock budget. A specialist can read only the observations linked to the current incident. Use an explicit rescan to collect fresh evidence.

For example, run `kdm analyze Pod/api -n production --explain --interactive` and ask “Why did the container restart?” Questions use the retained observations and their evidence IDs. Use `/rescan` to collect new observations. Exit with `exit`, `quit`, `/exit`, `/quit` or Esc.

Each exclusion takes a `fingerprint` copied from a result error (including its `v1:` prefix), a nonempty `reason`, and optionally `expiresAt`. A date such as `2026-12-11` covers that entire UTC day. An ISO timestamp with an offset expires at that instant. Invalid and duplicate rules fail validation. The file replaces the stored rule list for that run.

The fingerprint identifies the cluster, resource group, kind, namespace, name, container and check. Checks without a specific code also include their sanitized message. Recreating a named object can therefore match the same rule. Unverified cluster identities cannot match exclusions. Suppressed findings and evidence remain in JSON and audit exports. The legacy results, problem count and suggested fixes cover visible findings.

A complete scan exits 0 even when it detects workload problems. Partial or failed collection exits 1 and cancellation exits 130. Optional documentation and explanation failures have their own report status. JSON mode writes one report to stdout. Explanation requests use the selected provider and a versioned cache. Local fallback uses rules or the observed failures. With `--anonymize`, the prompt masks observed resource names and namespaces. The local report retains their original names.

**Baseline analyzer filters (24)**
- **Default 5 Core Filters**: `Pod`, `Deployment`, `Service`, `PersistentVolumeClaim`, `Node`
- **Additional 19 Expanded Filters**: `ReplicaSet`, `StatefulSet`, `DaemonSet`, `Job`, `CronJob`, `Ingress`, `ConfigMap`, `HorizontalPodAutoscaler`, `PodDisruptionBudget`, `NetworkPolicy`, `Events`, `Logs`, `Security`, `Storage`, `GatewayClass`, `Gateway`, `HTTPRoute`, `ValidatingWebhookConfiguration`, `MutatingWebhookConfiguration`
- **Integration Analyzers (3)**: `KEDA` (`scaledobjects`), `Kyverno` (`clusterpolicies`), `Prometheus` (`servicemonitors`)

**Optional profiles**

| Profile | Filters |
| --- | --- |
| `optional-crds` | ValidatingAdmissionPolicy, ValidatingAdmissionPolicyBinding, ResourceClaim, NodeClaim, NodePool, ClusterCatalog, ClusterExtension, ClusterServiceVersion, Subscription, InstallPlan, CatalogSource, OperatorGroup |
| `integrations` | ScaledObject, ScaledJob, PolicyReport, ClusterPolicyReport, PrometheusConfig |

Each filter can run individually. A cluster with only Karpenter installed can use `kdm analyze -f NodeClaim -f NodePool`. A profile requests every listed check, so unavailable APIs affect coverage. Missing status alone does not establish a failed workload. KDM evaluates conditions against the object generation when supplied.

KEDA checks Secret key presence in the TriggerAuthentication namespace. For ClusterTriggerAuthentication it verifies the referenced auth object. Kyverno report checks support the served `wgpolicyk8s.io/v1alpha2` API. PrometheusConfig reads mounted ConfigMap or Secret configuration, including gzip, up to 256 KiB after decompression. It checks YAML structure, scrape jobs and selected relabel rules. Evidence records the validator and counts. Full Prometheus semantic validation, external scrape files and generated configurations on unsupported volume sources are outside this validator’s coverage. The original KEDA, Kyverno and Prometheus filters remain available.

**Examples:**

```bash
kdm analyze
kdm analyze -n production -e
kdm analyze pod/payments-api --multi-agent --council-timeout 180000
kdm analyze --filter Pod --filter NetworkPolicy -o json
kdm analyze -e -a --export-audit ./incident-report.md
```

---

## `kdm show [target]`

Inspect cluster and container inventories either in an interactive tabbed TUI or via static terminal tables.

```bash
kdm show [target]
```

**Targets:**
- *(none)* — Launch interactive `ShowDashboard` (Containers, Pods, Runners, Nodes, Minikube)
- `containers` — Docker containers
- `pods` — Kubernetes pods
- `runners` — GitHub Actions self-hosted runner processes
- `nodes` — Kubernetes cluster nodes
- `minikube` — Minikube VM/cluster instances

**Interactive Shortcuts (`ShowDashboard`):**
- `Tab` / `Left` / `Right` / `Shift+Tab`: Switch resource tabs
- `Up` / `Down`: Move row selection
- `/`: Toggle search filter (`Enter` or `Esc` exits search input; `Esc` with active filter clears it)
- `Enter`: Open detail overlay for selected row (`Esc` or `b` closes)
- `Esc` / `b`: Go back • `q` / `Ctrl+C`: Exit

---

## `kdm health <target>`

Monitor host CPU/memory utilization alongside Kubernetes pods and Docker containers.

```bash
kdm health <target> [options]
```

| Target / Option | Description | Default |
| :--- | :--- | :--- |
| `<target>` | Required target: `all`, `containers`, or `pods` | — |
| `-w, --watch` | Continuously refresh health metrics | `false` |
| `-i, --interval <number>` | Refresh interval in seconds (`1`–`60`) | `5` |

**Interactive Shortcuts (`HealthDashboard`):**
- `Tab`: Cycle target (`all` → `containers` → `pods`)
- `w`: Toggle continuous watch mode
- `+` / `-`: Adjust refresh interval (`1`–`60` seconds)
- `Space`: Expand or collapse Kubernetes/Docker groups
- `Up` / `Down`: Navigate rows • `Enter`: Toggle item details
- `Esc` / `b`: Close details or go back • `q` / `Ctrl+C`: Exit

---

## `kdm watch`

Open the real-time workload monitoring dashboard across Kubernetes pods and Docker containers.

```bash
kdm watch
```

**Interactive Shortcuts (`WatchDashboard`):**
- `Tab` / `Left` / `Right`: Switch between Kubernetes Pods and Docker Containers panes
- `Up` / `Down`: Select workload
- `l`: View live log snapshot
- `t`: Launch `CopilotShell` pre-scoped to the selected workload
- `a`: Run quick AI diagnosis for the selected workload
- `r`: Request workload restart (`y` confirms, `n` / `Esc` cancels)
- `Esc` / `b`: Back • `q` / `Ctrl+C`: Exit

---

## `kdm logs [name]`

Search and stream container or pod logs. Passing `[name]` jumps straight into log streaming; omitting opens an interactive searchable selector.

```bash
kdm logs [name]
```

**Interactive Shortcuts (`LogsDashboard`):**
- **Selector Mode**: Type to search resource names, `Up` / `Down` to pick, `Enter` to open logs, `Esc` (or `b` when search empty) to go back, `q` / `Ctrl+C` to exit.
- **Log Viewer Mode**:
  - `Space`: Pause or resume log streaming
  - `t`: Toggle timestamps
  - `/`: Search within log output (`Enter` or `Esc` finishes query input)
  - `n` / `Shift+n`: Next / previous search match
  - `Esc` / `b`: Return to resource selector (or go back if opened with `[name]`)
  - `q` / `Ctrl+C`: Exit

---

## `kdm filters`

Manage default active analyzers used by `kdm analyze` when `-f` is omitted. Alias: `filter`.

```bash
kdm filters            # Interactive FiltersDashboard (TTY)
kdm filters list
kdm filters add <name>
kdm filters remove <name>
```

Built-in default active filters are `Pod`, `Deployment`, `Service`, `PersistentVolumeClaim`, and `Node`.

---

## `kdm custom-analyzer`

Add, list, or remove custom analyzers backed by shell commands or HTTP webhooks.

```bash
kdm custom-analyzer                         # Interactive CustomAnalyzerDashboard (TTY)
kdm custom-analyzer add <name> --command <cmd>
kdm custom-analyzer add <name> --url <url>
kdm custom-analyzer list
kdm custom-analyzer remove <name>
```

**Interactive Shortcuts (`CustomAnalyzerDashboard`):**
- `Up` / `Down`: Select custom analyzer • `a`: Launch 3-step add wizard • `d` / `Delete`: Remove selected rule (`y`/`n` confirm) • `Esc` / `b`: Cancel wizard / back • `q` / `Ctrl+C`: Exit.

---

## `kdm auth`

Configure, list, update, remove, or set the default AI provider backend.

```bash
kdm auth                     # Interactive AuthDashboard (TTY)
kdm auth list
kdm auth add [options]
kdm auth update <backend> [options]
kdm auth default <backend>
kdm auth remove <backend>
```

**Supported Configured Backend Names (`VALID_BACKENDS`):**
`openai`, `ollama`, `anthropic`, `noop`, `customrest`, `azure-openai`, `cohere`, `google-gemini`, `google-vertex`, `amazon-bedrock`, `huggingface`, `groq`, `ibm-watsonx`, `oci-genai`

> **Runtime Aliases:** In addition to configured names above, `kdm analyze -b <backend>` and internal factory calls recognize `google-genai`, `googlegenai`, `gemini` (routes to modern `@google/genai` client), `googlegemini`, `custom-rest`, `azureopenai`, `googlevertex`, `vertex`, `amazonbedrock`, `bedrock`, `hugging-face`, `ibmwatsonx`, `watsonx`, `ocigenai`.

**Options for `add` and `update`:**

| Flag | Applies To | Description | Default |
| :--- | :--- | :--- | :--- |
| `-b, --backend <backend>` | `add` only | Backend name (positional `<backend>` on `update`) | `openai` |
| `-m, --model <model>` | `add`, `update` | Model ID (e.g., `gpt-6-luna`, `gemini-3.8-flash`, `llama3.1`) | Provider default |
| `-p, --password <key>` | `add`, `update` | API key or credential | — |
| `-u, --baseurl <url>` | `add`, `update` | Custom base URL (e.g., `http://localhost:11434` for Ollama) | Provider default |
| `-t, --temperature <temp>` | `add`, `update` | Sampling temperature, 0 to 2 | `0.7` |
| `--topp <val>` | `add`, `update` | Nucleus sampling `topP`, above 0 and up to 1 | Provider default |
| `--topk <val>` | `add`, `update` | `topK` sampling, where the provider supports it | Provider default |
| `--maxtokens <val>` | `add`, `update` | Max response tokens, including thinking | Provider default |
| `--custom-header <Key=Value>` | `add`, `update` | Custom HTTP header (repeatable) | — |

Invalid numbers are rejected and nothing is saved. Current OpenAI, Claude and Gemini models reject sampling settings, so KDM leaves `--temperature`, `--topp` and `--topk` out of requests to them. If a provider retires the model you saved, choose another with `kdm auth update <backend> -m <model>`.

**Interactive Shortcuts (`AuthDashboard`):**
- `Up` / `Down`: Navigate providers • `a`: Add provider wizard • `e`: Edit selected provider • `d`: Set default provider • `r`: Remove confirmation (`y`/`n`) • `Esc` / `b`: Cancel / back • `q` / `Ctrl+C`: Exit.

**Examples:**

```bash
kdm auth add -b google-gemini -m gemini-3.8-flash -p "$GEMINI_API_KEY"
kdm auth add -b ollama -m llama3.1 -u http://localhost:11434
kdm auth default google-gemini
```

---

## `kdm cache`

Inspect and manage locally cached diagnostic results (`FileCacheProvider`).

```bash
kdm cache              # Interactive CacheDashboard (TTY)
kdm cache list
kdm cache get <key>
kdm cache remove <key>
kdm cache purge
```

**Interactive Shortcuts (`CacheDashboard`):**
- `Up` / `Down`: Select entry • `Enter`: Preview entry • `d` / `Delete` / `Backspace`: Remove entry • `p`: Purge confirmation (`y`/`n`) • `Esc`: Close preview or back • `q`: Exit.

---

## `kdm config`

Manage KDM persistent configuration (`conf` project `kdm-cli`) and alert integrations.

```bash
kdm config setup
kdm config list
kdm config set <key> <value>
kdm config clear
```

| Config Key (`kdm config set`) | Value Type | Notes |
| :--- | :--- | :--- |
| `multi_agent` | Boolean (`true`/`1`/`false`/`0`) | Enables Multi-Agent Council mode by default for `kdm analyze` |
| `alert_cooldown` | Integer (seconds) | Minimum seconds between repeated alert dispatches |
| `notification_service` | `discord` \| `email` \| `none` | Deprecated via `set`; use `kdm config setup` |
| `discord_webhook`, `email_host`, `email_port`, `email_user`, `email_to` | String (or integer for `email_port`) | Deprecated via `set`; use `kdm config setup` |
| `email_password` | *Rejected* | Cannot be stored in config; must use `KDM_SMTP_PASSWORD` |

---

## `kdm web`

Open KDM as a web app in your browser. It runs on your machine until you press `Ctrl+C`.

```bash
kdm web [options]
```

| Flag | Description | Default |
| :--- | :--- | :--- |
| `-p, --port <port>` | Port to use. `0` picks a free one | `4848`, or a free port if it is taken |
| `--no-open` | Print the link without opening a browser | `false` |

| Page | What it does |
| :--- | :--- |
| Overview | Failing workloads first, then connection, health, CPU and memory of Kubernetes and Docker |
| Workloads | Every Pod and container, with search and filters. Restarts a container or deletes a Pod after you confirm |
| Logs | Recent logs of a Pod or container, with search. Follows new lines |
| Analyze | Runs the same scan as `kdm analyze`, with live progress, cancel and a JSON download. **Fix** opens a guided fix for a finding |
| Copilot | The chat of `kdm copilot`, for the whole cluster, one workload or the last report. Type `/help` for the commands |
| Settings | AI providers (`kdm auth`), checks (`kdm filters`), custom checks (`kdm custom-analyzer`), alerts and council (`kdm config`), saved explanations (`kdm cache`) |

A guided fix follows the same steps as in the terminal: KDM checks the live resource, you enter a value, the Kubernetes API validates it with a dry run, and you approve the exact change. Each approval works once. KDM then waits until the workload is healthy and scans again. An approved change runs to its end even if you close the tab.

These still need the terminal: `kdm remediate`, `kdm update` and `kdm serve`.

The server binds to `127.0.0.1` and creates a new access token on each start. The browser receives it in the link and sends it with every request. Requests with another host name or origin are refused. Treat the link like a password: it can change your cluster, and custom checks run commands with your user account. Saved API keys, header values and webhook addresses are never sent to the browser.

---

## `kdm serve`

Run KDM as an interactive HTTP dashboard, a headless localhost HTTP API, or a Model Context Protocol (MCP) stdio server.

```bash
kdm serve [options]
```

| Flag | Description | Default |
| :--- | :--- | :--- |
| `-p, --port <port>` | Port for the HTTP server | `8080` |
| `--metrics-port <port>` | Metrics port option parsed by `serve` | — |
| `-b, --backend <backend>` | Default AI backend for `/analyze` | Configured default |
| `--http` | Run headless HTTP API server without TUI dashboard | `false` |
| `-f, --filter <filter>` | Default analyzer filters for HTTP `/analyze` (repeatable) | Default active filters |
| `--mcp` | Run JSON-RPC 2.0 MCP server over `stdin`/`stdout` | `false` |

### Interactive Serve Dashboard Controls

When invoked in interactive mode without `--http` or `--mcp`:
`s` start/stop HTTP server • `r` restart • `p` change port • `c` clear request logs • `Q` quit.

### HTTP Endpoints (`--http`, bound to `127.0.0.1`)

| Method & Path | Description |
| :--- | :--- |
| `GET /health` | Service status, uptime, and version (`{ status, uptime, version }`) |
| `GET /filters` | List active and available analyzers (`{ active, available }`) |
| `GET /config` | Current configuration with sensitive tokens/passwords masked as `****` |
| `POST /analyze` | Trigger cluster analysis (max 1 MB JSON body: `{ namespace, filters, explain, anonymize, backend }`). Invalid input returns 400, a larger body 413 |

### MCP Tools (`--mcp`, Protocol `2024-11-05`)

- `analyze_cluster`: Run Kubernetes analyzers with optional `namespace`, `filters`, `explain`, `backend`, `anonymize`.
- `list_filters`: Return configured `active` and `available` analyzer names.
- `get_cluster_health`: Check live Kubernetes API connectivity (`clusterConnected`) plus active/available filter summary.
- `get_resource_issues`: Filter analysis findings to a specific Kubernetes `kind` (`name` and `namespace` optional).

---

## `kdm update`

Install the latest `kdm-cli` from npm. KDM asks first, checks that the new version starts, and restores the previous one if it does not. Only a global npm installation can update itself.

```bash
kdm update            # Ask, then install
kdm update --check    # Only report whether a newer version exists
kdm update --yes      # Install without asking, for scripts
```

The command exits with 1 when npm cannot be reached or the update fails.

---

## Environment Variables

| Variable | Subsystem | Description |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | Gemini (`@google/genai`) | API key for `GoogleGenAIClient` |
| `GOOGLE_GENAI_API_KEY` | Gemini (`@google/genai`) | Alternate API key for `GoogleGenAIClient` |
| `GOOGLE_API_KEY` | Gemini / Google AI | Fallback API key env var for Google clients |
| `KDM_MULTI_AGENT` | `kdm analyze` | Set `true` or `1` to enable Multi-Agent Council mode globally |
| `KDM_COUNCIL_TIMEOUT_MS` | Python Bridge | Override Multi-Agent Council timeout in milliseconds (default `120000`) |
| `KDM_ALLOW_LOCAL_AGENTS` | Python Bridge | Set `1` or `true` in dev to resolve `agents/council.py` from CWD instead of packaged installation |
| `KDM_SMTP_PASSWORD` | Notifications | Required runtime SMTP password for Email alert delivery |
| `NODE_ENV` | Runtime | Setting `development` allows local CWD agent script resolution |
