<div align="center">
<pre>
██╗  ██╗██████╗ ███╗   ███╗
██║ ██╔╝██╔══██╗████╗ ████║
█████╔╝ ██║  ██║██╔████╔██║
██╔═██╗ ██║  ██║██║╚██╔╝██║
██║  ██╗██████╔╝██║ ╚═╝ ██║
╚═╝  ╚═╝╚═════╝ ╚═╝     ╚═╝
</pre>
</div>

<div align="center">

# KDM — Kubernetes + Docker Monitoring CLI

**Monitor Docker containers and Kubernetes pods from a single terminal interface.**

[![npm version](https://img.shields.io/npm/v/kdm-cli?style=flat-square&logo=npm&color=cb3837)](https://www.npmjs.com/package/kdm-cli)
[![npm downloads](https://img.shields.io/npm/dm/kdm-cli?style=flat-square&logo=npm&color=cb3837)](https://www.npmjs.com/package/kdm-cli)
[![npm all-time downloads](https://raw.githubusercontent.com/KDM-cli/kdm-cli/main/docs/npm-downloads.svg)](https://www.npmjs.com/package/kdm-cli)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![All Contributors](https://img.shields.io/github/all-contributors/KDM-cli/kdm-cli?color=ee8449&style=flat-square)](#contributors)
[![GitHub stars](https://img.shields.io/github/stars/KDM-cli/kdm-cli?style=flat-square&logo=github)](https://github.com/KDM-cli/kdm-cli)
[![Node](https://img.shields.io/badge/node-22.18%2B%20%2822.x%29%20%7C%2024%2B-339933?style=flat-square&logo=node.js)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?style=flat-square&logo=typescript)](https://www.typescriptlang.org)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen?style=flat-square)](CONTRIBUTING.md)

</div>

---

## Overview

KDM (Kubernetes Docker Monitor) is a lightweight CLI tool that automatically detects and monitors running Docker containers and Kubernetes pods. It provides real-time health status, live dashboards, log fetching, and alert notifications — all from your terminal.

Unlike tools that focus on a single runtime ([k9s] for Kubernetes or [lazydocker] for Docker), KDM gives you a **unified view** of both worlds.

[k9s]: https://k9scli.io/
[lazydocker]: https://github.com/jesseduffield/lazydocker

---

## Features

| Feature | Description |
|---------|-------------|
| **Auto-Detection** | Automatically discovers Docker containers, Kubernetes pods, and Minikube status |
| **Interactive AI Copilot** | 4-tab terminal shell (`kdm copilot`) with live `/pods`, `/containers`, `/analyze`, `/investigate`, `/diff`, and `/health` slash commands |
| **Unified Runner View** | Combined table of Docker and Kubernetes workloads (`kdm show runners`) |
| **Health Monitoring** | Color-coded CPU, memory, pod, and container health with continuous watch mode (`kdm health`) |
| **Live Watch Dashboard** | Real-time Ink TUI (`kdm watch`) with log snapshots (`l`), Copilot launch (`t`), AI diagnosis (`a`), and safe restarts (`r`) |
| **Log Fetching** | Searchable, live-streaming logs (`kdm logs`) with Docker-to-Kubernetes fallback |
| **Multi-Agent SRE** | Optional Python + Ollama council (`kdm analyze --multi-agent`) backed by a 4-tier Graceful Degradation Ladder |
| **AI Diagnostics** | Scan **24** built-in Kubernetes analyzers plus `KEDA`, `Kyverno`, and `Prometheus` integrations (`kdm analyze`) |
| **Crash Cause Hints** | Reads a crashed container's last log lines and names the likely cause in the fix dialog (`kdm analyze`, then `a`). Works offline, without an AI provider |
| **Codebase Investigator** | Correlates live cluster symptoms (OOMs, JVM `-Xmx` heap limits, missing `secretKeyRef` keys) with local YAML manifests and code |
| **Safe Remediation** | Declarative Zod-validated K8s/Docker tools guarded by explicit `[y/N]` confirmation (`SafetyPrompt`) and parameterized `execFile` auditing |
| **AI Providers** | Configure **14** AI backends (`kdm auth`) including OpenAI, Anthropic, Google Gemini (`@google/genai`), Vertex, Ollama, Bedrock, Groq, WatsonX, and OCI GenAI |
| **Local Cache** | SHA-256 local explanation cache (`kdm cache`) to save API tokens and reduce latency |
| **Dynamic Filters & CRDs** | Customize active filters (`kdm filters`) or add external script/webhook analyzers (`kdm custom-analyzer`) |
| **Web App** | Everything the terminal dashboards do, in your browser: workloads, logs, analysis, guided fixes, Copilot and settings (`kdm web`) |
| **MCP & HTTP Server** | Localhost REST API or JSON-RPC 2.0 Model Context Protocol (MCP) stdio server (`kdm serve`) |
| **Alert Notifications** | Send failure alerts via Discord webhook or email SMTP (`kdm config setup`) |

---

## Installation

<div align="center">

### Global Install

```bash
npm install -g kdm-cli
```

Update a global installation with `kdm update`, or check first with `kdm update --check`.

When a newer version is available, the `kdm` home screen also offers it. Press `i` to review it and `y` to install it and restart. KDM can only update a global npm installation, and restores the previous version if the new one does not start.

Set `KDM_NO_UPDATE=1` to disable version checks.

### Run Directly

```bash
npx kdm-cli
```

### Install in a Project

```bash
npm install kdm-cli
npx kdm
```

`npm install kdm-cli` adds the `kdm` executable to the project at
`./node_modules/.bin/kdm`; it does not add it to your system `PATH`. Use
`npx kdm` from that project, or choose the global installation above to run
`kdm` from any directory.

</div>

**Requirements:**

- [Node.js](https://nodejs.org) 22.18+ within 22.x, or 24+
- Docker daemon (for container features)
- Kubernetes cluster or [Minikube](https://minikube.sigs.k8s.io) (for pod features)

---

## Quick Start

Once installed, run KDM with no arguments to display the welcome banner, connection status, and available commands:

```bash
kdm
```

You should see output similar to:

```
Docker:      ✔ CONNECTED  (3 running)
Kubernetes:  ✔ CONNECTED  (5 running)
Minikube:    ✔ RUNNING
```

![KDM Quick Start Demo](docs/assets/demos/01-quickstart-home.gif)

<sub>📹 [Watch MP4](docs/assets/demos/01-quickstart-home.mp4)</sub>

---

## Usage

### Show Workloads

Display running containers, pods, or both in a formatted table.

```bash
kdm show runners       # Combined view: pods + containers
kdm show pods          # Kubernetes pods only
kdm show containers    # Docker containers only
kdm show minikube      # Minikube profile status
```

![KDM Show Workloads Demo](docs/assets/demos/02-show-workloads.gif)

<sub>📹 [Watch MP4](docs/assets/demos/02-show-workloads.mp4)</sub>

### Health Status

Check and monitor the health of your workloads with color-coded output.

```bash
kdm health all          # Both pods and containers
kdm health pods         # Pods only
kdm health containers   # Containers only
kdm health all -w       # Watch mode: auto-refresh every 5 seconds
kdm health pods -w -i 2  # Watch mode: refresh every 2 seconds
```

![KDM Health Status Demo](docs/assets/demos/03-health-status.gif)

<sub>📹 [Watch MP4](docs/assets/demos/03-health-status.mp4)</sub>

### Web App

Use KDM in your browser instead of the terminal.

```bash
kdm web                 # Starts KDM on this machine and opens your browser
kdm web --port 9000     # Use a specific port
kdm web --no-open       # Print the link without opening a browser
```

The web app uses the kubeconfig, Docker connection and AI providers that KDM already uses in your terminal. You can:

- see what needs attention, every Pod and container, and live logs
- restart a container or delete a Pod
- scan the cluster, with optional AI explanations, and ask Copilot about a workload or report
- fix a finding. KDM checks the change with a server dry run, shows it, and applies it only after you approve. Then it scans again
- change AI providers, checks, custom checks, alerts and saved explanations. The terminal uses the same settings

The server listens on `127.0.0.1` only. Each start creates a new private link, and requests without it are refused. While KDM is running, anyone with the link can read and change your workloads, and can run commands as you through custom checks. Do not share it. Saved API keys and webhook addresses are never sent to the browser. Press `Ctrl+C` to stop.

### Live Dashboard

Monitor all workloads in real time with an interactive terminal dashboard.

```bash
kdm watch               # Opens Ink-based live dashboard (t: Copilot, a: AI diagnose, l: logs, r: restart, Ctrl+C: exit)
```

![KDM Live Watch Dashboard Demo](docs/assets/demos/04-live-watch.gif)

<sub>📹 [Watch MP4](docs/assets/demos/04-live-watch.mp4)</sub>

### Interactive AI Copilot

Launch a 4-tab terminal AI Copilot (`Monitor`, `Agents`, `Diffs`, `Settings`) wired directly to live cluster tools and codebase investigation.

```bash
kdm copilot                     # Opens Copilot shell on tab 1 (Monitor)
kdm copilot checkout-api -t 2   # Pre-scope to a workload and open Agents tab
```

Inside Copilot, run live slash commands including `/pods [-n <namespace>]`, `/containers`, `/watch`, `/analyze [pod-name]`, `/investigate`, `/diff`, `/health`, `/help`, `/clear`, and `/quit`.

![KDM Interactive AI Copilot Demo](docs/assets/demos/05-ai-copilot.gif)

<sub>📹 [Watch MP4](docs/assets/demos/05-ai-copilot.mp4)</sub>

### Log Fetching

Retrieve and search live container or pod logs. Docker is tried first; Kubernetes is used as a fallback.

```bash
kdm logs                # Interactive searchable resource picker and log viewer
kdm logs <name>         # Open logs directly for container or pod name
```

![KDM Log Fetching Demo](docs/assets/demos/06-log-fetching.gif)

<sub>📹 [Watch MP4](docs/assets/demos/06-log-fetching.mp4)</sub>

### Diagnostics & AI Analysis

Scan your Kubernetes cluster across **24 built-in analyzers** (plus `KEDA`, `Kyverno`, `Prometheus`, and custom analyzers) for workload issues and get AI-powered troubleshooting advice or multi-agent root-cause synthesis.

```bash
kdm analyze                                            # Interactive AnalyzeDashboard in TTY / report in non-TTY
kdm analyze -n default                                 # Analyze resources in the 'default' namespace only
kdm analyze --multi-agent                              # Request council explanations for findings
kdm analyze deployment/checkout-api --multi-agent      # Target specific workload for multi-agent root-cause triaging
kdm analyze --multi-agent --council-timeout 180000     # Override Python council timeout (ms)
kdm analyze --explain                                  # Explain findings using the configured engine
kdm analyze --explain --backend google-gemini          # Force specific AI backend provider
kdm analyze --explain --anonymize --export-audit report.md # Redacted incident report export
kdm analyze --output json                              # Output results in structured JSON format
```

![KDM Diagnostics & AI Analysis Demo](docs/assets/demos/07-diagnostics-ai.gif)

<sub>📹 [Watch MP4](docs/assets/demos/07-diagnostics-ai.mp4)</sub>

### Multi-Agent SRE Architecture (`--multi-agent`)

Use `kdm analyze --profile core` to select 14 core Kubernetes checks for one run. Use `--profile default` for the original five checks. The optional `optional-crds` and `integrations` profiles cover admission policy, DRA, Karpenter, OLM, KEDA, Kyverno and Prometheus. Omitting the flag restores the saved filter selection.

Plain scans run the selected analyzers without starting AI or Python. A named workload scan resolves the root first and follows supported owner relationships by UID. For example, a Deployment scan can report failures on its differently named Pods.

For namespace-wide workload diagnostics, run `kdm analyze -n demo --profile core`. KDM links Pods to observed controllers by namespace, kind, name and UID. If both Deployment and Pod checks find problems and the ownership link is missing, the default scan also reads ReplicaSets to connect them. The report shows one related symptom and includes up to three distinct visible examples in explanations. JSON `results[].relatedFindingIds` links these examples to individual findings without changing counts.

Use `--explain` to request explanations. An explicit `--backend` selects that provider directly, including Ollama. The `--multi-agent` flag requests council explanations and takes precedence over the provider preference. Stored and environment council preferences only apply when explanation is requested. Council suggestions are advisory. KDM never runs model-generated commands. If a provider returns HTTP 429 during batch explanation, KDM checks the cache and falls back to local diagnostics for the rest of that scan. The next scan can contact the provider again.

Run `kdm analyze --multi-agent` to watch the council in an interactive terminal. Press **c** on a finding to investigate just its resource with the local council. The live view shows specialist reports as they arrive, followed by the lead review. A conclusive local rule can finish the diagnosis before specialists start. Narrow terminals switch to a compact list. JSON output stays free of progress messages.

### Review and apply a fix

In the interactive analyzer, select a finding and press **a**. KDM checks the Pod and owner in the original context. For a supported issue, edit the proposed memory limit, enter a trusted image with a tag or digest, or supply the correct HTTP readiness path or port. The memory suggestion doubles the current limit. Check node capacity and application usage first. An image pull error may also mean the registry needs credentials.

Press **Enter** for a Kubernetes server dry run. Review the context, namespace, target, container and exact field change. Press **y** to patch the live cluster or **n** or **Esc** to cancel. Template changes affect all replicas of a Deployment, StatefulSet or DaemonSet. For other findings, and for standalone Pods, see [Reviewed fixes in Analyze](#reviewed-fixes-in-analyze). Your Kubernetes identity needs read access to the resources and patch permission on the target.

KDM rechecks the target and uses a conditional JSON Patch. It waits up to 90 seconds for rollout readiness, checks the workload and its Pods again, and refreshes the dashboard. A named Pod or ReplicaSet view follows its controller across replacement. **Resolved** requires a healthy rollout and complete checks. A timeout or failed check leaves the change in place and the outcome unverified. Press **r** to scan again.

JSON reports include `findings`, `evidence` and the existing `results`. Match a finding's `evidenceIds` to evidence records to see the observed resource, source, time interval and collection outcome. Custom analyzer assertions are marked `analyzerReported`. A standalone scan without a resolved cluster uses `unverified` for its cluster identity.

Scans check API discovery and share reads within one run. The defaults allow 1,000 API calls, 15 seconds per call, 120 seconds per scan, 64 KiB per container log, 16 MiB of report evidence and 256 MiB of resources held in memory. Denied reads and truncation reduce coverage.

JSON reports include `mode` and `coverage.status`. Check coverage before interpreting the workload count. A partial, failed or cancelled scan can have zero findings and still return the legacy status `ProblemDetected`. Noninteractive scans exit with 0 for complete coverage, 1 for partial or failed collection and 130 for cancellation.

#### CLI Flags & Configuration Options

| Option | Method | Description |
|--------|--------|-------------|
| `--multi-agent` | CLI Flag | Enables Multi-Agent Council for `kdm analyze` |
| `--model <model>` | CLI Flag | Overrides model (e.g. `llama3.1`, `qwen2.5-coder`, `gemini-3.8-flash`) |
| `--council-timeout <ms>` | CLI Flag | Overrides Python council timeout in milliseconds (default `120000`) |
| `--export-audit <path>` | CLI Flag | Exports redacted Markdown or JSON incident audit report |
| `multi_agent: true` | Config Store | Prefer council when explaining findings |
| `KDM_MULTI_AGENT=true` | Environment | Prefer council for explained scans in this environment |

#### Council fallback

For an explicit council scan, Node sends the visible findings and brokers reads of their retained evidence. Python evaluates structured rules before loading Ollama. Unresolved incidents use the selected Ollama endpoint, bounded specialist investigations and a validator. Reports cite the original observation IDs. If the council fails, the scan keeps its findings and labels the local heuristic or raw-summary fallback.

### Reviewed fixes in Analyze

In the `kdm analyze` dashboard, press `a` on a finding tied to a live Kubernetes resource. KDM suggests a value when it knows one and otherwise asks for it, checks the exact change with a server dry run, and writes only after you press `y`. It can correct images, memory limits, readiness probes, resource requests, commands and environment variables, create a missing Secret or ConfigMap, or change one field such as `spec.selector.app=web`.

Standalone Pods cannot be edited in place for most fields. KDM warns you, then deletes and recreates the Pod.

For a crashing container the dialog shows its last log lines. If a memory limit was already raised and the container still runs out of memory, KDM says that it may be a leak and stops suggesting a higher limit. It sees earlier limits of Deployments, and of standalone Pods that KDM recreated.

#### Likely crash cause

When the app itself exits, the dialog also names the likely cause if the log is clear enough:

```
Likely cause the app cannot reach another service (100% sure, from the log). Check that it is running and that the host and port are correct.
Last log lines before the crash
  Error: connect ECONNREFUSED 10.0.0.5:5432
```

| Area | Causes KDM can name |
|------|---------------------|
| **Network** | Another service cannot be reached, port already in use, TLS certificate problem |
| **Configuration** | Missing setting, invalid setting or config file, failed login or access check |
| **Files and image** | Missing file, permission denied, missing package or library, start command that cannot run |
| **Resources** | Out of memory, disk or volume full |
| **App and data** | Bug in the app code, missing database table or column |

- KDM reads up to 100 log lines for this and shows the last 5. It works offline with a small built-in model, so the lines are not sent anywhere.
- The hint is a guess and can be wrong. It appears only when KDM is at least 60% sure, and it never fills in or applies a fix.
- There is no hint when Kubernetes already reports `OOMKilled`, because the cause is known.

### Approved Deployment remediation

`kdm remediate` is an opt-in terminal workflow requiring Python 3 and kubectl. Use it when a Deployment is deliberately paused, has pending replica updates, and the operator has decided to continue the rollout.

```sh
kdm remediate resume-deployment api --context staging -n demo
```

Review the context, API server, namespace, UID, resource version, replica evidence and JSON Patch. Type the displayed approval token within two minutes. Enter cancels. KDM checks permission and reads the target again before sending one patch. An atomic UID and resource-version check rejects concurrent changes.

The command reads the Deployment once after the patch. A successful resume requires the controller to observe the new generation and all desired replicas to be updated and available. Partial means the spec changed and rollout convergence is pending. Failed indicates a contradictory pause state or an observed rollout deadline failure. Inconclusive means the write or its effect could not be established. For a pending rollout, inspect it with `kubectl --context staging -n demo rollout status deployment/api`.

To stop further rollout progress, use the UID and generation returned by the resume and approve the inverse patch separately.

```sh
kdm remediate restore-pause api --context staging -n demo --after-uid <uid> --after-generation <generation>
```

Restoring the pause affects future rollout activity. Pods already replaced retain their new template. Each run prints the path of its private JSONL audit under `~/.kdm/remediation/`. The CLI is the only entry point for this workflow. Chat, HTTP and MCP continue to expose diagnostic operations.

![KDM Approved Deployment Remediation Demo](docs/assets/demos/08-remediation.gif)

<sub>📹 [Watch MP4](docs/assets/demos/08-remediation.mp4)</sub>

### AI Providers (Auth)

Manage AI backend settings and credentials. KDM supports **14** configured AI backends (`openai`, `ollama`, `anthropic`, `noop`, `customrest`, `azure-openai`, `cohere`, `google-gemini`, `google-vertex`, `amazon-bedrock`, `huggingface`, `groq`, `ibm-watsonx`, `oci-genai`), plus modern Google GenAI (`@google/genai`, aliased as `google-genai` / `gemini`).

```bash
kdm auth add -b openai -m gpt-6-luna -p <key>         # Configure OpenAI gpt-6-luna with API key
kdm auth add -b google-gemini -m gemini-2.5-flash -p <key> # Configure Gemini
kdm auth add -b ollama -m llama3.1                   # Configure local Ollama llama3.1
kdm auth list                                        # List configured AI backends and settings
kdm auth default ollama                              # Set default active AI backend
kdm auth remove openai                               # Remove backend credentials from config
kdm auth update ollama -t 0.2                        # Update settings (e.g. set temperature to 0.2)
```

![KDM AI Providers & Cache Demo](docs/assets/demos/09-auth-cache.gif)

<sub>📹 [Watch MP4](docs/assets/demos/09-auth-cache.mp4)</sub>

### Local Explanation Cache

KDM caches AI explanations locally to save API tokens and reduce network latency.

```bash
kdm cache list              # List all cached AI explanation keys
kdm cache get <key>         # Retrieve cached text for a key
kdm cache remove <key>      # Delete a specific cached entry
kdm cache purge             # Clear all cached AI explanations
```

### Analyzer Filters

By default, KDM runs all core resource analyzers. You can customize which analyzers are active using the interactive checklist dashboard or CLI subcommands:

```bash
kdm filters                 # Open interactive checklist dashboard with instant persistence
kdm filters list            # List active filters and available inactive ones
kdm filters add Ingress     # Add Ingress analyzer to active default filters list
kdm filters remove Ingress  # Remove analyzer from active list (falls back to defaults)
```

![KDM Analyzer Filters & Custom Analyzers Demo](docs/assets/demos/10-filters-custom.gif)

<sub>📹 [Watch MP4](docs/assets/demos/10-filters-custom.mp4)</sub>

### Custom Analyzers

Register custom commands or HTTP webhooks to analyze additional resources. Return a JSON object with `kind`, `name`, optional `namespace` and an `errors` array of objects with `text`, or an array of these results. Return `[]` for a clean scan. Empty or malformed output fails the check. Each transport has a 30-second timeout and a 1 MiB output limit.

```bash
kdm custom-analyzer                                                        # Interactive rule manager (TTY required)
kdm custom-analyzer add my-check --command "./check-workloads" # Emit JSON analyzer results
kdm custom-analyzer add my-webhook --url "https://api.my-org.internal/check"  # Add custom HTTP analyzer
kdm custom-analyzer list                                                     # List all custom analyzers
kdm custom-analyzer remove keda                                              # Remove custom analyzer
```

### HTTP & MCP Server

Run KDM in server mode. KDM can run as a standard REST API or as a **Model Context Protocol (MCP)** server, enabling seamless integration with AI agents (like Claude Desktop).

```bash
kdm serve --port 8080       # In a terminal, press s to start the HTTP server
kdm serve --mcp             # Start KDM JSON-RPC MCP server over stdio
```

Without an interactive terminal, HTTP mode starts the loopback listener directly and prints the assigned address. Use port 0 to request a free port.

![KDM HTTP & MCP Server Demo](docs/assets/demos/11-http-mcp-server.gif)

<sub>📹 [Watch MP4](docs/assets/demos/11-http-mcp-server.mp4)</sub>

### Configuration

Set up notification services and manage configuration interactively.

```bash
kdm config setup        # Interactive setup (Discord webhook / Email SMTP)
kdm config list         # Show current configuration
kdm config set <key> <value>   # Set a specific value
kdm config clear        # Clear all configuration
```

### Help

```bash
kdm --help              # Show all commands and options
kdm <command> --help    # Show help for a specific command
```

---

## Configuration

KDM stores configuration locally using the [`conf`](https://github.com/sindresorhus/conf) package.

### Config File Location

| OS      | Path |
|---------|------|
| macOS   | `~/Library/Application Support/kdm-cli` |
| Linux   | `~/.config/kdm-cli` |
| Windows | `%APPDATA%\kdm-cli` |

### Environment Variables

| Variable | Description |
|----------|-------------|
| `GEMINI_API_KEY`, `GOOGLE_GENAI_API_KEY`, `GOOGLE_API_KEY` | API key lookup order for `GoogleGenAIClient` (`@google/genai`) |
| `KDM_MULTI_AGENT` | Set `true` or `1` to prefer the council when requesting explanations without an explicit backend |
| `KDM_COUNCIL_TIMEOUT_MS` | Override Python Multi-Agent Council timeout in milliseconds (default `120000`) |
| `KDM_ALLOW_LOCAL_AGENTS` | Set `1` or `true` in local dev to allow CWD `agents/council.py` resolution |
| `KDM_SMTP_PASSWORD` | SMTP password (must be set at runtime; never stored in config) |
| `NODE_ENV` | Setting `development` enables local CWD agent script resolution |

### Notification Services

Set up alerts to be notified when containers restart or pods enter failure states (`CrashLoopBackOff`, `ImagePullBackOff`, `Failed`, etc.).

```bash
kdm config setup
```

Supports:

- **Discord** — via webhook URL
- **Email (SMTP)** — via SMTP credentials

Alerts are rate-limited with a configurable cooldown (default: 300 seconds).

```bash
kdm config set alert_cooldown 600   # 10 minutes between alerts
```

---

## Alert Monitoring

KDM automatically checks for failure conditions and sends notifications when configured:

| Condition | Severity | Source |
|-----------|----------|--------|
| Container restarting | Warning | Docker |
| Container non-zero exit | Critical | Docker |
| Pod phase is `Failed` | Critical | Kubernetes |
| `CrashLoopBackOff` | Critical | Kubernetes |
| `ImagePullBackOff` | Critical | Kubernetes |
| `CreateContainerConfigError` | Critical | Kubernetes |

---

## Technical Stack

| Technology | Purpose |
|------------|---------|
| [TypeScript] + [Node.js] | Runtime and language (`Node 22.18+ within 22.x, or 24+`) |
| [Commander.js] | CLI framework and argument parsing |
| [@google/genai] | Modern Google Gemini SDK, thought-preserving sessions, and function calling |
| [Zod] | Runtime schema validation and OpenAPI tool schema conversion |
| [dockerode] | Docker daemon API client |
| [@kubernetes/client-node] | Kubernetes API client |
| [Python 3] + [Ollama] | Multi-agent SRE council and local LLM execution |
| [Ink] + [React] | Interactive terminal UI (`CopilotShell`, dashboards, and `SafetyPrompt`) |
| [chalk] | Terminal string coloring |
| [cli-table3] | Table rendering |
| [conf] | Persistent configuration |
| [nodemailer] | Email alerts |
| [tsup] | High-performance bundler |
| [Vitest] | Unit and end-to-end integration test runner |

[TypeScript]: https://www.typescriptlang.org
[Node.js]: https://nodejs.org
[Commander.js]: https://github.com/tj/commander.js
[@google/genai]: https://github.com/googleapis/js-genai
[Zod]: https://zod.dev
[dockerode]: https://github.com/apocas/dockerode
[@kubernetes/client-node]: https://github.com/kubernetes-client/javascript
[Python 3]: https://www.python.org
[Ollama]: https://ollama.com
[Ink]: https://github.com/vadimdemedes/ink
[React]: https://react.dev
[chalk]: https://github.com/chalk/chalk
[cli-table3]: https://github.com/cli-table/cli-table3
[conf]: https://github.com/sindresorhus/conf
[nodemailer]: https://nodemailer.com
[tsup]: https://tsup.egoist.dev
[Vitest]: https://vitest.dev

---

## Documentation

- [Command Reference](docs/guides/commands.md) — Complete CLI flags, Copilot slash commands, TUI shortcuts, HTTP/MCP endpoints, and env vars
- [Architecture & Internals](docs/guides/architecture.md) — How KDM works end-to-end (analyzers, Multi-Agent Council, 4-tier ladder, declarative tools, and safety gate)
- [What Is KDM?](docs/guides/what-is-kdm.md) — Introduction, core capabilities, setup, and concepts
- [Coding Style Guide](docs/guides/coding-style.md) — Code health thresholds and style rules
- [Documentation Index & Changelog](docs/README.md)
- [Contribution Guide](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security Policy](SECURITY.md)

## Repository Structure

```text
.
├── bin/                   # CLI executable entrypoint (kdm)
├── config/                # Default specialist model routing (agents.yaml)
├── src/
│   ├── commands/          # Commander CLI command definitions
│   ├── analyzers/         # 24 built-in Kubernetes & custom resource analyzers
│   ├── integrations/      # Optional KEDA, Kyverno, and Prometheus analyzers
│   ├── analysis/          # Core analysis pipeline, preflight probes, 4-tier fallback
│   ├── rules/             # Deterministic offline Kubernetes rule engine
│   ├── ai/                # 14 AI backends + GoogleGenAIClient / GeminiSession
│   ├── agent/             # AgentRegistry, AgentTool, CodebaseInvestigator, Python bridge
│   ├── tools/             # Declarative Zod-validated Kubernetes & Docker tools
│   ├── remediation/       # SafetyPrompt [y/N] confirmation gate & parameterized executor
│   ├── server/            # Localhost HTTP API & stdio MCP server
│   ├── ui/                # React Ink TUI dashboards & CopilotShell
│   ├── config/            # Persistent store, schema validation, legacy migration
│   ├── cache/             # Local explanation file cache provider
│   ├── monitor/           # Alert delivery (Discord webhooks / SMTP email)
│   └── __tests__/         # Vitest unit, baseline, and e2e test suites
├── agents/
│   ├── council.py         # Python + Ollama multi-agent council entrypoint
│   ├── core/              # Evidence model, event streaming, sanitization
│   ├── specialists/       # Domain specialists (runtime, config, resource)
│   ├── orchestration/     # Multi-agent orchestration and tool loop
│   ├── synthesis/         # Consensus hypothesis formulation & investigation
│   ├── validation/        # Cross-agent validation checks
│   ├── remediation/       # Planner, safety policy, post-fix verification
│   ├── rules/             # Python deterministic rule evaluators
│   ├── tools/             # Python Kubernetes & Docker runtime tools
│   └── tests/             # Pytest / unittest suite for Python agents
└── docs/
    ├── guides/            # Architecture, commands, coding style, intro guides
    ├── releases/          # Versioned changelogs (v*.md)
    └── plans/             # Architecture plans & design specifications
```

---

## Contributing

We welcome contributions of all kinds — bug reports, feature suggestions, and pull requests.

Please read our [Contribution Guide](CONTRIBUTING.md) and [Code of Conduct](CODE_OF_CONDUCT.md) before getting started.

### Development Setup

```bash
git clone https://github.com/KDM-cli/kdm-cli.git
cd kdm-cli
npm install
npm run dev        # Watch mode for development
npm test           # Run test suite
npm run build      # Production build
npm run --silent kdm -- --version
npm run --silent kdm -- analyze --profile core --multi-agent
```

The `kdm` npm script runs the checkout's compiled CLI, even if a different version is installed globally. Rebuild after editing source files. For scripts, use `show runners` or `analyze --output json`. The dashboards for `show` without a target, `health`, `logs` and `watch` require interactive input and output. A failed resource read returns exit code 1. A partial `show runners` report still includes data from the reachable source.

---

## Contributors

Thanks goes to these wonderful people ([emoji key](https://allcontributors.org/docs/en/emoji-key)):

<div align="center">

<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="https://yuvraj-sarathe.github.io/Portfolio/"><img src="https://avatars.githubusercontent.com/u/216678101?v=4?s=100" width="100px;" alt="Yuvraj Sarathe"/><br /><sub><b>Yuvraj Sarathe</b></sub></a><br /><a href="#infra-Yuvraj-Sarathe" title="Infrastructure (Hosting, Build-Tools, etc)">🚇</a> <a href="#doc-Yuvraj-Sarathe" title="Documentation">📖</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/utkarsh232005"><img src="https://avatars.githubusercontent.com/u/137105846?v=4?s=100" width="100px;" alt="Utkarsh Patrikar"/><br /><sub><b>Utkarsh Patrikar</b></sub></a><br /><a href="#code-utkarsh232005" title="Code">💻</a> <a href="#infra-utkarsh232005" title="Infrastructure (Hosting, Build-Tools, etc)">🚇</a> <a href="#maintenance-utkarsh232005" title="Maintenance">🚧</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/blut-agent"><img src="https://avatars.githubusercontent.com/u/278569635?v=4?s=100" width="100px;" alt="blut-agent"/><br /><sub><b>blut-agent</b></sub></a><br /><a href="#code-blut-agent" title="Code">💻</a> <a href="#doc-blut-agent" title="Documentation">📖</a> <a href="#security-blut-agent" title="Security">🛡️</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/Rishiraj-Pathak-27"><img src="https://avatars.githubusercontent.com/u/180004050?v=4?s=100" width="100px;" alt="Rishiraj Pathak"/><br /><sub><b>Rishiraj Pathak</b></sub></a><br /><a href="#code-Rishiraj-Pathak-27" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/fizyxbt"><img src="https://avatars.githubusercontent.com/u/17788586?v=4?s=100" width="100px;" alt="fizyxbt"/><br /><sub><b>fizyxbt</b></sub></a><br /><a href="#security-fizyxbt" title="Security">🛡️</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/Akanshagore"><img src="https://avatars.githubusercontent.com/u/271256844?v=4?s=100" width="100px;" alt="Akansha Gore"/><br /><sub><b>Akansha Gore</b></sub></a><br /><a href="#code-akanshagore" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://kunal-khare-sre.netlify.app/"><img src="https://avatars.githubusercontent.com/u/136145336?v=4?s=100" width="100px;" alt="Kunal Khare"/><br /><sub><b>Kunal Khare</b></sub></a><br /><a href="#code-kunaldevxxx" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="https://www.dynosuprovo.in.net/"><img src="https://avatars.githubusercontent.com/u/143953131?v=4?s=100" width="100px;" alt="Suprovo Mallick (DYNO)"/><br /><sub><b>Suprovo Mallick (DYNO)</b></sub></a><br /><a href="#code-DYNOSuprovo" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/harbinresearcher"><img src="https://avatars.githubusercontent.com/u/245993535?v=4?s=100" width="100px;" alt="Luochenchen"/><br /><sub><b>Luochenchen</b></sub></a><br /><a href="#code-harbinresearcher" title="Code">💻</a> <a href="#test-harbinresearcher" title="Tests">⚠️</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://portfolio-s57e.vercel.app"><img src="https://avatars.githubusercontent.com/u/149791354?v=4?s=100" width="100px;" alt="Channa Karawita"/><br /><sub><b>Channa Karawita</b></sub></a><br /><a href="#code-Ch4nnXDev" title="Code">💻</a> <a href="#test-Ch4nnXDev" title="Tests">⚠️</a></td>
    </tr>
  </tbody>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->

</div>

This project follows the [All Contributors](https://github.com/all-contributors/all-contributors) specification. Contributions of any kind are welcome!

---

## License

[MIT License](LICENSE) — See [LICENSE](LICENSE) for full terms.

<div align="center">

**Maintained by [KDM-cli](https://github.com/KDM-cli)** &middot; Built with ❤️ by the community

</div>
