/**
 * Declarative Docker Tools — KDM v4.0.0
 * =====================================
 * Host container monitoring, inspection, diagnostic, and remediation tools
 * conforming to BaseDeclarativeTool with safety gating.
 */

import { z } from 'zod';
import { DeclarativeTool } from './declarative-tool';
import { getDockerClient } from '../docker/client';
import { executeRemediationCommand } from '../remediation/executor';

const containerReference = z.string().regex(/^[a-z0-9][a-z0-9_.-]*$/i, 'Expected a Docker container ID or name');

function isValidStreamByte(byte: number): boolean {
  return byte === 1 || byte === 2;
}

function readFramePayload(buffer: Buffer, offset: number): { payload: Buffer; nextOffset: number } {
  const start = offset + 8;
  if (start > buffer.length) throw new Error('Invalid Docker log frame header');
  if (!isValidStreamByte(buffer[offset])) throw new Error('Invalid Docker log frame header');
  const end = start + buffer.readUInt32BE(offset + 4);
  if (end > buffer.length) throw new Error('Incomplete Docker log frame');
  return { payload: buffer.subarray(start, end), nextOffset: end };
}

function decodeLogFrames(buffer: Buffer): string {
  const payloads: Buffer[] = [];
  for (let offset = 0; offset < buffer.length;) {
    const frame = readFramePayload(buffer, offset);
    payloads.push(frame.payload);
    offset = frame.nextOffset;
  }
  return Buffer.concat(payloads).toString('utf8');
}

function formatContainerRow(c: any) {
  const names: string[] = c.Names ?? [];
  const firstName = names[0] ?? '';
  return {
    id: c.Id.substring(0, 12),
    name: firstName.replace('/', '') || 'unknown',
    image: c.Image,
    state: c.State,
    status: c.Status,
    created: c.Created,
    ports: c.Ports,
  };
}

function formatContainerState(state: any) {
  return {
    state: state.Status,
    status: state.Status,
    exitCode: state.ExitCode,
    oomKilled: state.OOMKilled,
    restarting: state.Restarting,
    startedAt: state.StartedAt,
    finishedAt: state.FinishedAt,
  };
}

function resolveContainerName({ rawName, fallback }: { rawName?: string; fallback: string }): string {
  if (!rawName) return fallback;
  return rawName.replace('/', '') || fallback;
}

function formatContainerInspection({ info, containerId }: { info: any; containerId: string }) {
  const state = info.State ?? {};
  const config = info.Config ?? {};
  return {
    containerId: info.Id ? info.Id.substring(0, 12) : containerId,
    name: resolveContainerName({ rawName: info.Name, fallback: containerId }),
    image: config.Image,
    ...formatContainerState(state),
    env: config.Env,
    mounts: info.Mounts,
  };
}

async function readContainerLogsViaSdk(params: {
  containerId: string;
  tail: number;
  stdout: boolean;
  stderr: boolean;
  timestamps: boolean;
}): Promise<string> {
  const container = getDockerClient().getContainer(params.containerId);
  const info = await container.inspect();
  const logsBuf = await container.logs({
    stdout: params.stdout,
    stderr: params.stderr,
    tail: params.tail,
    timestamps: params.timestamps,
  });
  return info.Config?.Tty === false ? decodeLogFrames(logsBuf) : String(logsBuf);
}

function formatContainerLogStreams(ctx: { stdout: boolean; stderr: boolean; output: { stdout: string; stderr: string } }): string {
  const streams: string[] = [];
  if (ctx.stdout && ctx.output.stdout) streams.push(ctx.output.stdout);
  if (ctx.stderr && ctx.output.stderr) streams.push(ctx.output.stderr);
  return streams.join('\n');
}

async function readContainerLogsViaCli(params: {
  containerId: string;
  tail: number;
  stdout: boolean;
  stderr: boolean;
  timestamps: boolean;
}): Promise<string> {
  const tsArgs = params.timestamps ? ['--timestamps'] : [];
  const cmdResult = await executeRemediationCommand([
    'docker', 'logs', '--tail', String(params.tail), ...tsArgs, params.containerId,
  ]);
  if (!cmdResult.success) {
    throw new Error(`Failed to retrieve logs for ${params.containerId}: ${cmdResult.stderr}`);
  }
  return formatContainerLogStreams({ stdout: params.stdout, stderr: params.stderr, output: cmdResult });
}

function filterContainersByStatus(ctx: { containers: any[]; status?: string }) {
  if (!ctx.status || ctx.status === 'all') return ctx.containers;
  return ctx.containers.filter((c) => String(c.State ?? '').toLowerCase() === ctx.status);
}

function buildContainerLogQuery(params: {
  containerId: string;
  tail?: number;
  stdout?: boolean;
  stderr?: boolean;
  timestamps?: boolean;
}) {
  return {
    containerId: params.containerId,
    tail: params.tail ?? 100,
    stdout: params.stdout !== false,
    stderr: params.stderr !== false,
    timestamps: params.timestamps ?? false,
  };
}

async function fetchContainerLogsWithFallback(query: {
  containerId: string;
  tail: number;
  stdout: boolean;
  stderr: boolean;
  timestamps: boolean;
}): Promise<string> {
  try {
    return await readContainerLogsViaSdk(query);
  } catch {
    return readContainerLogsViaCli(query);
  }
}

// ─── 1. docker_list_containers ──────────────────────────────────────────────

export const dockerListContainersTool = new DeclarativeTool({
  name: 'docker_list_containers',
  description: 'List Docker containers on the host with optional status filtering (all, running, exited, restarting).',
  safety: 'read_only',
  riskLevel: 'low',
  parameters: z.object({
    all: z.boolean().optional().default(true).describe('Include stopped containers (default: true)'),
    status: z.enum(['all', 'running', 'exited', 'restarting', 'paused']).optional().default('all').describe('Filter containers by state'),
    limit: z.number().int().positive().optional().describe('Maximum number of containers to return'),
  }),
  execute: async ({ all, status, limit }) => {
    const rawContainers = await getDockerClient().listContainers({ all: all ?? true });
    const filtered = filterContainersByStatus({ containers: rawContainers, status });
    const containers = filtered.slice(0, limit).map(formatContainerRow);
    return { count: containers.length, containers };
  },
});

// ─── 2. docker_inspect_container ────────────────────────────────────────────

export const dockerInspectContainerTool = new DeclarativeTool({
  name: 'docker_inspect_container',
  description: 'Inspect detailed configuration, state, exit code, health, and network settings of a Docker container.',
  safety: 'read_only',
  riskLevel: 'low',
  parameters: z.object({
    containerId: containerReference.describe('Docker container ID or container name'),
  }),
  execute: async ({ containerId }) => {
    const container = getDockerClient().getContainer(containerReference.parse(containerId));
    const info = await container.inspect();
    return formatContainerInspection({ info, containerId });
  },
});

// ─── 3. docker_get_logs ─────────────────────────────────────────────────────

export const dockerGetLogsTool = new DeclarativeTool({
  name: 'docker_get_logs',
  description: 'Retrieve stdout and stderr logs from a specified Docker container.',
  safety: 'read_only',
  riskLevel: 'low',
  parameters: z.object({
    containerId: containerReference.describe('Docker container ID or name'),
    tail: z.number().int().positive().optional().default(100).describe('Number of lines from end of log (default: 100)'),
    stdout: z.boolean().optional().default(true).describe('Include stdout'),
    stderr: z.boolean().optional().default(true).describe('Include stderr'),
    timestamps: z.boolean().optional().default(false).describe('Include timestamps'),
  }),
  execute: async ({ containerId, tail, stdout, stderr, timestamps }) => {
    containerReference.parse(containerId);
    const query = buildContainerLogQuery({ containerId, tail, stdout, stderr, timestamps });
    const output = await fetchContainerLogsWithFallback(query);

    const lines = output.split('\n').filter((l) => l.trim().length > 0);
    return {
      containerId,
      tail,
      linesCount: lines.length,
      logs: output,
      lines,
    };
  },
});

// ─── 4. docker_restart_container (Mutating) ─────────────────────────────────

async function restartViaSdkOrCli(containerId: string, timeoutSeconds: number): Promise<void> {
  try {
    const container = getDockerClient().getContainer(containerId);
    await container.restart({ t: timeoutSeconds });
  } catch {
    const cmd = ['docker', 'restart', '-t', String(timeoutSeconds), containerId] as const;
    const result = await executeRemediationCommand(cmd);
    if (!result.success) {
      throw new Error(`Failed to restart container ${containerId}: ${result.stderr}`);
    }
  }
}

export const dockerRestartContainerTool = new DeclarativeTool({
  name: 'docker_restart_container',
  description: 'Restart a running or stopped Docker container. This is a mutating operation.',
  safety: 'mutating',
  riskLevel: 'medium',
  parameters: z.object({
    containerId: containerReference.describe('Docker container ID or name to restart'),
    timeoutSeconds: z.number().int().min(0).optional().default(10).describe('Seconds to wait before killing the container'),
  }),
  execute: async ({ containerId, timeoutSeconds }, context) => {
    containerReference.parse(containerId);
    if (context?.dryRun) throw new Error('Docker restart does not support dry run.');
    await restartViaSdkOrCli(containerId, timeoutSeconds ?? 10);

    return {
      success: true,
      containerId,
      status: 'Restarted successfully',
    };
  },
});
