/** A Copilot command that starts with a slash. */
export interface SlashCommandDefinition {
  command: string;
  description: string;
  usage?: string;
}

/** Commands that Copilot understands. */
export const DEFAULT_SLASH_COMMANDS: SlashCommandDefinition[] = [
  { command: '/pods', description: 'Inspect Kubernetes pods in namespace', usage: '/pods [-n <namespace>]' },
  { command: '/containers', description: 'Inspect Docker containers', usage: '/containers [--all]' },
  { command: '/watch', description: 'Launch live cluster monitoring dashboard', usage: '/watch' },
  { command: '/analyze', description: 'Scan Kubernetes resources', usage: '/analyze [pod-name]' },
  { command: '/ask', description: 'Ask about the retained diagnostic report' },
  { command: '/rescan', description: 'Refresh the current diagnostic report' },
  { command: '/investigate', description: 'Inspect local workspace manifests' },
  { command: '/diff', description: 'View pending remediation changes' },
  { command: '/health', description: 'Check Docker and Kubernetes connectivity', usage: '/health' },
  { command: '/help', description: 'Display available slash commands', usage: '/help' },
  { command: '/clear', description: 'Clear terminal screen', usage: '/clear' },
  { command: '/quit', description: 'Exit shell', usage: '/quit' },
  { command: '/exit', description: 'Exit shell', usage: '/exit' },
];

/** Commands that need KDM to do work. The others only change the screen, so each interface handles them itself. */
export const SERVER_COMMANDS = ['/pods', '/containers', '/analyze', '/ask', '/rescan', '/investigate', '/health'];
