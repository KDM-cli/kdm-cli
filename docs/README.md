# KDM CLI Documentation

## Guides & Reference

- **[What Is KDM?](guides/what-is-kdm.md)** — Introduction, core capabilities, setup, and concepts
- **[How KDM Works: Architecture & Internals](guides/architecture.md)** — End-to-end architecture, Multi-Agent Council, 4-tier degradation ladder, declarative tools, and safety gating
- **[CLI Command Reference](guides/commands.md)** — Complete commands, flags, Copilot slash commands, interactive TUI shortcuts, HTTP/MCP APIs, and environment variables
- **[Coding Style & CodeScene Compliance](guides/coding-style.md)** — Code health thresholds, complexity rules, and refactoring patterns

## Planning & Specs

- **[Migration Plans](plan/migration/README.md)** — Index of workflow scope, architecture, source reviews and reference inventory
- **[K8sGPT Workflow Scope](plan/migration/k8sgpt-workflow-scope-plan.md)** — Analyzer-first scanning, optional explanations and report-grounded follow-up
- **[Earlier Multi-Agent Roadmap](plan/migration/multi-agent-implementation-plan.md)** — Historical architecture specification; current migration scope takes precedence

## Documentation Layout

| Path | Purpose |
| :--- | :--- |
| `docs/guides/` | Concept guides, architecture internals, CLI command reference, and coding standards |
| `docs/releases/` | Per-version release notes (`v*.md`) generated and indexed automatically |
| `docs/plan/migration/` | Migration scope, engineering plans, source comparisons, reference inventory and historical roadmap |

---

## Latest Release Notes (v2.0.1)
Published on: 2026-06-11

### Commits

- chore: release v2.0.1
- fix(watch): add responsive layout and dynamic name truncation to Live Dashboard
- test: merge duplicate test structures into a single sequential flow in alerts.test.ts
- test: isolate fetch mock using vi.stubGlobal in alerts.test.ts
- refactor(health): reduce complexity of fetchHealthRows method
- fix(health): force alert notifications on health command runs
- chore(deps): bump nodemailer from 8.0.7 to 8.0.10
- chore(deps): bump dockerode from 4.0.12 to 5.0.0
- chore(deps-dev): bump vitest from 4.1.7 to 4.1.8
- chore(deps-dev): bump @vitest/coverage-v8 from 4.1.7 to 4.1.8
- chore(deps-dev): bump @types/node from 20.19.40 to 25.9.2
- chore(deps): bump react and @types/react
- chore(deps): bump ink from 4.4.1 to 7.0.5
- chore(deps): bump commander from 14.0.3 to 15.0.0
- chore(deps): bump step-security/harden-runner from 2.19.2 to 2.19.4

---
## Version History

* [v2.0.1](releases/v2.0.1.md)
* [v2.0.0](releases/v2.0.0.md)
* [v1.2.5](releases/v1.2.5.md)
* [v1.2.3](releases/v1.2.3.md)
* [v1.2.2](releases/v1.2.2.md)
* [v1.2.1](releases/v1.2.1.md)
* [v1.2.0](releases/v1.2.0.md)
* [v1.1.3](releases/v1.1.3.md)
