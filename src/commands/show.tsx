import { requireDashboardTerminal } from './dashboard-terminal';
import React from 'react';
import { Command } from 'commander';
import { render } from 'ink';
import { logger } from '../utils/logger';
import { createSpinner } from '../ui/spinner';
import { renderTable } from '../ui/table';
import { getRunningContainers } from '../docker/containers';
import { getRunningPods } from '../kubernetes/pods';
import { getMinikubeStatus } from '../minikube/client';
import { listNodes } from '../kubernetes/resources';
import { ShowDashboard } from '../ui/show/ShowDashboard';
import type * as k8s from '@kubernetes/client-node';
import chalk from 'chalk';
import { statusTone } from '../kubernetes/pod-status';

const podStatusCell = (status: string) =>
  ({ healthy: chalk.green, pending: chalk.yellow, failing: chalk.red })[statusTone(status)](status);

export const registerShowCommand = (program: Command) => {
  program
    .command('show [target]')
    .description('Show running resources (interactive dashboard) or specific resources (static table)')
    .action(async (target) => {
      if (!target) {
        if (!requireDashboardTerminal('show')) return;
        process.stdout.write('\x1Bc');
        const app = render(<ShowDashboard />);
        await app?.waitUntilExit?.();
        return;
      }
      if (target === 'containers') {
        await showContainers();
      } else if (target === 'pods') {
        await showPods();
      } else if (target === 'runners') {
        await showRunners();
      } else if (target === 'minikube') {
        await showMinikube();
      } else if (target === 'nodes') {
        await showNodes();
      } else {
        process.exitCode = 1;
        logger.error(`Unknown target: ${target}. Valid targets are: runners, pods, containers, nodes, minikube.`);
      }
    });
};

export const showContainers = async () => {
  const spinner = createSpinner('Fetching Docker containers...').start();
  try {
    const containers = await getRunningContainers();
    spinner.stop('Docker containers fetched successfully');

    if (containers.length === 0) {
      logger.warn('No running Docker containers found.');
      return;
    }

    renderTable({
      head: ['CONTAINER ID', 'NAME', 'IMAGE', 'STATUS', 'STATE'],
      rows: containers.map((c) => [
        c.id,
        c.name,
        c.image.substring(0, 30) + (c.image.length > 30 ? '...' : ''),
        c.status,
        c.state === 'running' ? chalk.green(c.state) : chalk.red(c.state),
      ]),
    });
  } catch (error) {
    process.exitCode = 1;
    spinner.fail('Failed to fetch Docker containers');
  }
};

export const showPods = async () => {
  const spinner = createSpinner('Fetching Kubernetes pods...').start();
  try {
    const pods = await getRunningPods();
    spinner.stop('Kubernetes pods fetched successfully');

    if (pods.length === 0) {
      logger.warn('No running Kubernetes pods found.');
      return;
    }

    renderTable({
      head: ['POD NAME', 'NAMESPACE', 'STATUS', 'RESTARTS', 'NODE'],
      rows: pods.map((p) => [
        p.name,
        p.namespace,
        podStatusCell(p.status),
        p.restarts > 0 ? chalk.red(p.restarts) : chalk.green('0'),
        p.node,
      ]),
    });
  } catch (error) {
    process.exitCode = 1;
    spinner.fail('Failed to fetch Kubernetes pods');
  }
};

export const showRunners = async () => {
  const spinner = createSpinner('Fetching runners (Containers + Pods)...').start();

  const [containerRes, podRes] = await Promise.allSettled([
    getRunningContainers(),
    getRunningPods()
  ]);

  const anyFailed = containerRes.status === 'rejected' || podRes.status === 'rejected';
  if (containerRes.status === 'rejected' && podRes.status === 'rejected') {
    process.exitCode = 1;
    spinner.fail('Unable to fetch runners. Docker and Kubernetes are unreachable.');
    return;
  }
  if (anyFailed) {
    process.exitCode = 1;
    spinner.warn('Some runners could not be fetched');
  } else {
    spinner.stop('Runners fetched successfully');
  }

  const containers = containerRes.status === 'fulfilled' ? containerRes.value : [];
  const pods = podRes.status === 'fulfilled' ? podRes.value : [];

  if (containerRes.status === 'rejected') {
    logger.warn('Docker is unreachable, showing only Kubernetes pods (if any).');
  }
  if (podRes.status === 'rejected') {
    logger.warn('Kubernetes is unreachable, showing only Docker containers (if any).');
  }

  if (containers.length === 0 && pods.length === 0) {
    if (!anyFailed) logger.warn('No running containers or pods found.');
    return;
  }

  renderTable({
    head: ['TYPE', 'NAME / ID', 'NAMESPACE / IMAGE', 'STATUS', 'NODE / STATE'],
    rows: [
      ...pods.map((p) => [
        chalk.blue('Pod'),
        p.name,
        p.namespace,
        podStatusCell(p.status),
        p.node,
      ]),
      ...containers.map((c) => [
        chalk.cyan('Container'),
        c.name,
        c.image.substring(0, 30) + (c.image.length > 30 ? '...' : ''),
        c.status,
        c.state === 'running' ? chalk.green(c.state) : chalk.red(c.state),
      ])
    ],
  });
};

export const showNodes = async () => {
  const spinner = createSpinner('Fetching Kubernetes nodes...').start();
  try {
    const nodeList = await listNodes();
    spinner.stop('Kubernetes nodes fetched successfully');

    if (nodeList.length === 0) {
      logger.warn('No Kubernetes nodes found.');
      return;
    }

    renderTable({
      head: ['NAME', 'STATUS', 'ROLE', 'INTERNAL-IP', 'CPU', 'MEMORY'],
      rows: nodeList.map((n: k8s.V1Node) => {
        const name = n.metadata?.name || 'Unknown';
        const readyCondition = n.status?.conditions?.find(c => c.type === 'Ready');
        const status = readyCondition?.status === 'True' ? chalk.green('Ready') : chalk.red('NotReady');
        const labels = n.metadata?.labels ?? {};
        const role = 'node-role.kubernetes.io/control-plane' in labels
          ? 'control-plane'
          : 'node-role.kubernetes.io/master' in labels
          ? 'master'
          : '<none>';
        const internalIp = n.status?.addresses?.find(a => a.type === 'InternalIP')?.address || '-';
        const cpu = n.status?.capacity?.cpu || '-';
        const memory = n.status?.capacity?.memory || '-';
        return [name, status, role, internalIp, cpu, memory];
      }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.exitCode = 1;
    spinner.fail(`Failed to fetch Kubernetes nodes: ${message}`);
  }
};

const showMinikube = async () => {
  const spinner = createSpinner('Fetching Minikube status...').start();
  try {
    const statusList = await getMinikubeStatus();
    spinner.stop('Minikube status fetched successfully');

    renderTable({
      head: ['NAME', 'HOST', 'KUBELET', 'APISERVER', 'MESSAGE'],
      rows: statusList.map((s) => [
        s.Name || '-',
        s.Host === 'Running' ? chalk.green(s.Host) : (s.Host === 'Stopped' ? chalk.red(s.Host) : chalk.yellow(s.Host || '-')),
        s.Kubelet === 'Running' ? chalk.green(s.Kubelet) : chalk.yellow(s.Kubelet || '-'),
        s.APIServer === 'Running' ? chalk.green(s.APIServer) : chalk.yellow(s.APIServer || '-'),
        s.Message || '-',
      ]),
    });
  } catch (error) {
    process.exitCode = 1;
    spinner.fail((error as NodeJS.ErrnoException).code === 'ENOENT'
      ? 'Minikube is not installed on this system'
      : 'Failed to fetch Minikube status. Check the driver with minikube status.');
  }
};
