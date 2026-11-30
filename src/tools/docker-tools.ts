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

function decodeLogFrames(buffer: Buffer): string {
  const payloads: Buffer[] = [];
  for (let offset = 0; offset < buffer.length;) {
    const start = offset + 8;
    if (start > buffer.length || buffer[offset] < 1 || buffer[offset] > 2) {
      throw new Error('Invalid Docker log frame header');
    }
    const end = start + buffer.readUInt32BE(offset + 4);
    if (end > buffer.length) throw new Error('Incomplete Docker log frame');
    payloads.push(buffer.subarray(start, end));
    offset = end;
  }
  return Buffer.concat(payloads).toString('utf8');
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
    const filtered = status && status !== 'all'
      ? rawContainers.filter(container => container.State?.toLowerCase() === status)
      : rawContainers;
    const containers = filtered.slice(0, limit).map(c => ({
          id: c.Id.substring(0, 12),
          name: c.Names?.[0]?.replace('/', '') || 'unknown',
          image: c.Image,
          state: c.State,
          status: c.Status,
          created: c.Created,
          ports: c.Ports,
    }));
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
    const docker = getDockerClient();
    const container = docker.getContainer(containerReference.parse(containerId));
    const info = await container.inspect();

    return {
      containerId: info.Id ? info.Id.substring(0, 12) : containerId,
      name: info.Name?.replace('/', '') || containerId,
      image: info.Config?.Image,
      state: info.State?.Status,
      status: info.State?.Status,
      exitCode: info.State?.ExitCode,
      oomKilled: info.State?.OOMKilled,
      restarting: info.State?.Restarting,
      startedAt: info.State?.StartedAt,
      finishedAt: info.State?.FinishedAt,
      env: info.Config?.Env,
      mounts: info.Mounts,
    };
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
    let output = '';
    try {
      const docker = getDockerClient();
      const container = docker.getContainer(containerId);
      const info = await container.inspect();
      const logsBuf = await container.logs({
        stdout: stdout ?? true,
        stderr: stderr ?? true,
        tail: tail ?? 100,
        timestamps: timestamps ?? false,
      });
      output = info.Config?.Tty === false ? decodeLogFrames(logsBuf) : String(logsBuf);
    } catch {
      // Fallback to docker logs CLI
      const cmdResult = await executeRemediationCommand(
        ['docker', 'logs', '--tail', String(tail ?? 100), ...(timestamps ? ['--timestamps'] : []), containerId]
      );
      if (!cmdResult.success) {
        throw new Error(`Failed to retrieve logs for ${containerId}: ${cmdResult.stderr}`);
      }
      output = [stdout !== false ? cmdResult.stdout : '', stderr !== false ? cmdResult.stderr : ''].filter(Boolean).join('\n');
    }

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
    try {
      const docker = getDockerClient();
      const container = docker.getContainer(containerId);
      await container.restart({ t: timeoutSeconds ?? 10 });
    } catch {
      // Fallback to docker restart CLI
      const cmd = ['docker', 'restart', '-t', String(timeoutSeconds ?? 10), containerId] as const;
      const result = await executeRemediationCommand(cmd);
      if (!result.success) {
        throw new Error(`Failed to restart container ${containerId}: ${result.stderr}`);
      }
    }

    return {
      success: true,
      containerId,
      status: 'Restarted successfully',
    };
  },
});
