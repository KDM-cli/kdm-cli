# What Is KDM?

KDM, short for Kubernetes Docker Monitor, is a terminal-based monitoring CLI for developers and DevOps engineers who work with both Docker and Kubernetes.

It gives you one command-line tool for checking local Docker containers, Kubernetes pods, Minikube status, workload health, logs, live dashboards, and alert notifications.

> Note: The project is named **KDM** and the executable command is `kdm`. If you see “KDC” in notes or conversations, it usually refers to this KDM CLI.

## Why KDM Exists

Many local development and DevOps workflows involve more than one runtime:

- Docker containers running locally.
- Kubernetes pods running in a local or remote cluster.
- Minikube profiles for local Kubernetes testing.
- Services that need quick health checks and logs.

Tools such as `docker ps`, `kubectl get pods`, and `kubectl logs` are powerful, but they focus on separate layers. KDM combines the most common monitoring actions into one CLI so you can inspect Docker and Kubernetes workloads from a single terminal interface.

## What KDM Can Do

KDM currently supports:

- Auto-detecting Docker, Kubernetes, and Minikube availability.
- Launching an interactive 4-tab AI **Copilot Shell** (`kdm copilot`) with live cluster/codebase slash commands (`/pods`, `/containers`, `/analyze`, `/investigate`, `/diff`, `/health`, `/watch`).
- Showing Docker containers, Kubernetes pods, unified runners, nodes, and Minikube profiles (`kdm show`).
- Checking host CPU/RAM and workload health with watch mode (`kdm health`), live workload monitoring with Copilot/AI/restart actions (`kdm watch`), and searchable log streaming (`kdm logs`).
- Cluster diagnostics across **24 built-in Kubernetes analyzers** plus `KEDA`, `Kyverno`, and `Prometheus` integrations (`kdm analyze`), with single-prompt AI explanations (`--explain`), redacted incident exports (`--export-audit`), and an autonomous **Multi-Agent SRE Council** (`--multi-agent`) backed by a 4-tier Graceful Degradation Ladder.
- Managing **14 AI backend providers** (OpenAI, Anthropic, Google Gemini / `@google/genai`, Google Vertex AI, Ollama, Azure OpenAI, Amazon Bedrock, Cohere, Hugging Face, Groq, IBM watsonx, OCI GenAI, Custom REST, No-op) via `kdm auth`.
- Local explanation caching (`kdm cache`) and custom external command/webhook analyzers (`kdm custom-analyzer`).
- Declarative Kubernetes and Docker tools with human-in-the-loop `SafetyPrompt` confirmation (`[y/N]`) and parameterized `execFile` remediation auditing.
- HTTP REST API (`127.0.0.1`) and JSON-RPC 2.0 Model Context Protocol (MCP) stdio server modes (`kdm serve`).
- Alert notifications through Discord webhook or email SMTP (`kdm config setup`).

## Core Commands

### Welcome And Connection Check

Run:

```bash
kdm
```

KDM checks:

- Docker connection.
- Kubernetes connection.
- Minikube availability.
- Running container count.
- Running pod count.

It then prints a small dashboard and command summary.

### Show Workloads

```bash
kdm show runners
kdm show pods
kdm show containers
kdm show minikube
```

`kdm show runners` combines Docker containers and Kubernetes pods in one table.

### Health Checks

```bash
kdm health all
kdm health pods
kdm health containers
```

Watch mode:

```bash
kdm health all -w
kdm health pods -w -i 2
```

The `-w` flag keeps refreshing the health output. The `-i` flag controls the refresh interval in seconds.

### Live Dashboard

```bash
kdm watch
```

This opens an Ink-based terminal UI that refreshes workload data automatically.

### Logs

```bash
kdm logs <name>
```

KDM attempts to fetch logs for the given workload name. Docker is tried first, and Kubernetes can be used as a fallback depending on the workload.

### Interactive AI Copilot (`kdm copilot`)

```bash
kdm copilot
kdm copilot checkout-api -t 2
```

Opens the 4-tab terminal Copilot shell (**Monitor**, **Agents**, **Diffs**, **Settings**) with live slash commands such as `/pods`, `/containers`, `/analyze`, `/investigate`, `/diff`, and `/health`.

### Diagnostics & AI Analysis

```bash
kdm analyze
kdm analyze --explain --backend ollama
kdm analyze deployment/checkout-api --multi-agent --council-timeout 180000
kdm analyze -n default --explain --anonymize --export-audit ./incident.md
```

Runs 24 built-in Kubernetes analyzers (plus `KEDA`, `Kyverno`, `Prometheus`, and custom analyzers) and optionally escalates to single-provider AI explanations or the local Python + Ollama Multi-Agent Council with automatic deterministic fallback.

### AI Providers (Auth)

```bash
kdm auth add -b openai -m gpt-4o -p <key>
kdm auth default openai
kdm auth list
```

Configure credentials and parameters for various AI provider backends.

### Local Explanation Cache

```bash
kdm cache list
kdm cache purge
```

Manage cached AI explanations to save API tokens.

### Analyzer Filters

```bash
kdm filters list
kdm filters add Ingress
```

Enable or disable specific default analyzers.

### Custom Analyzers

```bash
kdm custom-analyzer add keda --command "kubectl get scaledobjects -A -o json"
kdm custom-analyzer list
```

Register external commands or webhooks to analyze CustomResourceDefinitions (CRDs).

### Server & MCP Modes

```bash
kdm serve --port 8080
kdm serve --mcp
```

Start the KDM server in HTTP REST mode or stdio Model Context Protocol (MCP) mode.

### Configuration

```bash
kdm config setup
kdm config list
kdm config set <key> <value>
kdm config clear
```

Use `kdm config setup` to configure notifications interactively.

## How KDM Works

KDM combines a **TypeScript / Node.js CLI and React Ink TUI** with a **Python + Ollama multi-agent council**, **deterministic rule engine**, **declarative cluster tools**, and **local codebase investigation**.

For full architecture diagrams, subsystem contracts, and data flows, see [How KDM Works: Architecture & Internals](architecture.md) and the [CLI Command Reference](commands.md).

At a high level:

```text
User runs `kdm` (TTY dashboard, `copilot`, `analyze`, `watch`, `serve`, ...)
        |
        v
Commander parses command & flags -> Probes Docker / Kubernetes / Minikube
        |
        +--> Live TUI Dashboards / CopilotShell (Ink + React)
        |        - Slash commands, log streaming, declarative tools & SafetyPrompt [y/N]
        |
        +--> Analysis Engine (24 K8s Analyzers + Integrations + Custom Analyzers)
                 |
                 v
        4-Tier Degradation Ladder (`--multi-agent`) or Single AI Provider
          1. Python Multi-Agent Council (agents/council.py -> Ollama)
          2. Deterministic Rule Engine (OOMKilled, ImagePull, CrashLoop, Probe, Scheduling)
          3. Configured Cloud AI Client (OpenAI, Gemini @google/genai, Anthropic, ...)
          4. Raw Kubernetes Event/Log Summary -> Optional Audit Export & Alerts
```

## Main Internal Components

### CLI Layer

KDM uses Commander.js to register 12 command groups: `show`, `health`, `watch`, `logs`, `config`, `analyze`, `filters`, `auth`, `cache`, `serve`, `custom-analyzer`, and `copilot`. In an interactive TTY without arguments, `kdm` opens `InitialDashboard`; in non-TTY/CI environments, it prints runtime connection probes and CLI help.

### Docker Layer

KDM uses `dockerode` to communicate with the Docker daemon.

It can:

- Check whether Docker is reachable.
- List containers.
- Read container status.
- Detect restart or failed-exit states.
- Trigger alerts for unhealthy Docker conditions.

Docker must be running for Docker-based features to work.

### Kubernetes Layer

KDM uses `@kubernetes/client-node` to communicate with Kubernetes.

It loads Kubernetes configuration from the default kubeconfig location, usually:

```text
~/.kube/config
```

It can:

- Check whether the Kubernetes API is reachable.
- List pods across namespaces.
- Read pod phase and restart counts.
- Detect common failure states such as `Failed`, `CrashLoopBackOff`, `ImagePullBackOff`, and `CreateContainerConfigError`.

### Minikube Layer

KDM can check whether Minikube is installed and whether profiles are running.

This is useful for local Kubernetes development where Docker and Minikube are both part of the workflow.

### UI Layer

KDM uses:

- `chalk` for terminal colors.
- `cli-table3` for tables.
- `Ink` and `React` for the live dashboard.

### Config Layer

KDM stores local configuration (general options and configured AI backends) with the `conf` package.

Config locations:

| OS | Location |
|---|---|
| macOS | `~/Library/Application Support/kdm-cli` |
| Linux | `~/.config/kdm-cli` |
| Windows | `%APPDATA%\kdm-cli` |

### AI Integration & Agent Subsystem

- **AI Client Factory (`src/ai/factory.ts`)**: Instantiates 14 configured backends (including `GoogleGenAIClient` powered by `@google/genai` and `GeminiSession` multi-turn thought-signature preservation, plus OpenAI, Anthropic, Ollama, Vertex AI, Bedrock, Azure OpenAI, Groq, WatsonX, OCI GenAI, Cohere, Hugging Face, Custom REST, and `noop`).
- **Declarative Tool Registry & Safety Gate (`src/tools/`, `src/remediation/`)**: Exposes 13 Zod-validated Kubernetes & Docker tools categorized as `read_only` or `mutating`. Any cluster mutation passes through an explicit `[y/N]` `SafetyPrompt` and executes via parameterized `execFile` with an immutable audit trail.
- **Agent Delegation & Investigation (`src/agent/`)**: `AgentRegistry` and `AgentTool` (`delegate_to_agent`, `maxDepth = 2`) support subagent workflows such as `CodebaseInvestigatorAgent`, which cross-checks local Kubernetes YAML manifests and JVM `-Xmx` heap flags against live cluster memory limits and Secret keys.
- **Python Council Bridge (`src/agent/python-bridge.ts`)**: Runs packaged `agents/council.py` with role-specific Ollama models (`config/agents.yaml`), streaming real-time NDJSON progress into the TUI with a 4-tier deterministic/cloud fallback ladder.

### Cache Layer

Handles SHA-256 keying and filesystem caching of diagnostic AI explanations to minimize external API roundtrips.

### Server & MCP Daemon

Exposes KDM capabilities via HTTP API or JSON-RPC Model Context Protocol (MCP) server daemon over stdio, enabling AI agent tools (like Claude Desktop) to trigger diagnostic checks.

### Alert Layer

KDM can send alerts when it detects failure states.

Supported notification targets:

- Discord webhook.
- Email SMTP.

Examples of alert-worthy states:

- Docker container restarting.
- Docker container exited with non-zero code.
- Kubernetes pod phase is `Failed`.
- Kubernetes container is in `CrashLoopBackOff`.
- Kubernetes container is in `ImagePullBackOff`.

SMTP passwords should be provided through:

```bash
KDM_SMTP_PASSWORD
```

This avoids storing plaintext SMTP credentials in local config.

## Requirements

KDM requires:

- Node.js 22.18 or later in the 22.x line, or Node.js 24 and later.
- npm or another compatible Node package manager.
- Docker Desktop or Docker Engine for Docker features.
- Kubernetes cluster access (`~/.kube/config`) for Kubernetes features.
- Optional: Python 3 + Ollama (`ollama>=0.4.0`) for local `--multi-agent` council execution.
- Optional: Minikube for local Kubernetes status checks.

Check Node:

```bash
node --version
npm --version
```

Check Docker:

```bash
docker version
docker ps
```

Check Kubernetes:

```bash
kubectl config current-context
kubectl get pods --all-namespaces
```

## Installing KDM

The easiest installation method on all operating systems is npm:

```bash
npm install -g kdm-cli
```

After installation:

```bash
kdm --help
```

You can also run KDM without global installation:

```bash
npx kdm-cli
```

## Install On macOS

### 1. Install Node.js

Recommended with Homebrew:

```bash
brew install node
```

Or install Node.js from:

```text
https://nodejs.org
```

### 2. Install Docker

Install Docker Desktop for macOS:

```text
https://www.docker.com/products/docker-desktop/
```

Start Docker Desktop, then verify:

```bash
docker ps
```

### 3. Install Kubernetes Tooling

For local Kubernetes with Minikube:

```bash
brew install kubectl minikube
minikube start
```

Verify:

```bash
kubectl get pods --all-namespaces
```

### 4. Install KDM

```bash
npm install -g kdm-cli
```

### 5. Run KDM

```bash
kdm
```

## Install On Linux

The exact package manager depends on the distribution.

### 1. Install Node.js

Ubuntu or Debian:

```bash
sudo apt update
sudo apt install -y nodejs npm
```

If your distro provides an old Node.js version, install a newer release from NodeSource or use `nvm`.

Using `nvm`:

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.7/install.sh | bash
nvm install 24
nvm use 24
```

### 2. Install Docker

Ubuntu or Debian:

```bash
sudo apt update
sudo apt install -y docker.io
sudo systemctl enable --now docker
```

Allow your user to run Docker without `sudo`:

```bash
sudo usermod -aG docker "$USER"
```

Then log out and log back in.

Verify:

```bash
docker ps
```

### 3. Install Kubernetes Tooling

Install `kubectl` using your distro package manager or the official Kubernetes instructions.

For Minikube:

```bash
curl -LO https://storage.googleapis.com/minikube/releases/latest/minikube-linux-amd64
sudo install minikube-linux-amd64 /usr/local/bin/minikube
minikube start
```

Verify:

```bash
kubectl get pods --all-namespaces
```

### 4. Install KDM

```bash
npm install -g kdm-cli
```

If global npm installs require elevated permissions, prefer fixing npm's global prefix or use `nvm`.

### 5. Run KDM

```bash
kdm
```

## Install On Windows

### 1. Install Node.js

Download and install the LTS version from:

```text
https://nodejs.org
```

Verify in PowerShell:

```powershell
node --version
npm --version
```

### 2. Install Docker Desktop

Install Docker Desktop for Windows:

```text
https://www.docker.com/products/docker-desktop/
```

Enable WSL 2 integration if you use WSL-based development.

Verify:

```powershell
docker ps
```

### 3. Install Kubernetes Tooling

Docker Desktop can enable a local Kubernetes cluster from its settings.

Alternatively, install Minikube:

```powershell
winget install Kubernetes.minikube
winget install Kubernetes.kubectl
minikube start
```

Verify:

```powershell
kubectl get pods --all-namespaces
```

### 4. Install KDM

```powershell
npm install -g kdm-cli
```

### 5. Run KDM

```powershell
kdm
```

If PowerShell cannot find `kdm`, restart the terminal and confirm npm's global bin directory is in your `PATH`.

## Install From Source

Use this when contributing to KDM or testing local changes.

```bash
git clone https://github.com/KDM-cli/kdm-cli.git
cd kdm-cli
npm install
npm run build
npm test
```

Run the local CLI:

```bash
node bin/kdm.js --help
```

For development:

```bash
npm run dev
```

## First-Time Setup

After installing, run:

```bash
kdm
```

Then configure notifications if needed:

```bash
kdm config setup
```

For email alerts, set the SMTP password as an environment variable.

macOS or Linux:

```bash
export KDM_SMTP_PASSWORD="your-smtp-password"
```

Windows PowerShell:

```powershell
$env:KDM_SMTP_PASSWORD="your-smtp-password"
```

Then check config:

```bash
kdm config list
```

## Common Troubleshooting

### `kdm: command not found`

The npm global binary directory may not be in your `PATH`.

Check:

```bash
npm bin -g
```

Then add that directory to your shell profile or reinstall Node using a tool like `nvm`.

### Docker Shows Disconnected

Check that Docker is running:

```bash
docker ps
```

On Linux, make sure your user can access the Docker socket:

```bash
sudo usermod -aG docker "$USER"
```

Log out and log back in after changing Docker group membership.

### Kubernetes Shows Disconnected

Check your kubeconfig:

```bash
kubectl config current-context
kubectl get pods --all-namespaces
```

If using Minikube:

```bash
minikube status
minikube start
```

### Email Alerts Do Not Send

Check:

- SMTP host.
- SMTP port.
- SMTP user.
- Recipient email.
- `KDM_SMTP_PASSWORD` environment variable.
- Provider-specific app password requirements.

For Gmail, accounts with two-factor authentication usually require an app password.

### Discord Alerts Do Not Send

Check:

- Webhook URL starts with `https://discord.com/api/webhooks/`.
- The webhook still exists.
- The selected Discord channel allows webhook posts.

## Recommended Daily Workflow

Start with a quick status check:

```bash
kdm
```

Inspect all workloads:

```bash
kdm show runners
```

Check health:

```bash
kdm health all
```

Watch continuously during development:

```bash
kdm watch
```

Inspect logs when something fails:

```bash
kdm logs <container-or-pod-name>
```

## Future Direction

With 24 built-in Kubernetes analyzers, the interactive AI Copilot shell, `CodebaseInvestigatorAgent`, multi-backend AI explanations, declarative cluster tools with human-gated remediation, explanation caching, custom analyzers, and HTTP/MCP server modes, KDM covers end-to-end terminal troubleshooting for Kubernetes and Docker.

Planned areas of exploration include:
- Deeper automated post-remediation rollout verification loops.
- Expanded integration analyzers for additional ecosystem CRDs.
- Multi-cluster context aggregation views.
