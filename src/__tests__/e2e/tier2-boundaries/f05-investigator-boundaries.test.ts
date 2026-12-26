import { describe, it, expect } from 'vitest';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodebaseInvestigatorAgent } from '../../../agent/investigator';

describe('Tier 2: F-05 Codebase Investigator Boundaries & Corner Cases', () => {
  it('TC-E2E-T2-F05-01: Empty workspace directory (zero manifests) returns clean finding', async () => {
    const report = await CodebaseInvestigatorAgent.run({ workspaceFiles: {} });
    expect(report.discoveredManifests).toHaveLength(0);
    expect(report.findings[0].issue).toContain('No relevant configuration or manifest files discovered');
  });

  it('TC-E2E-T2-F05-02: Syntactically broken YAML/Dockerfile in repository skipped with warning', async () => {
    const mockFiles = {
      'broken.yaml': ':::broken syntax: [unclosed list\nmemory: 256Mi\nJAVA_OPTS: "-Xmx768m"',
      'valid.yaml': 'apiVersion: v1\nkind: Service\n',
    };

    const report = await CodebaseInvestigatorAgent.run({ workspaceFiles: mockFiles });
    expect(report.discoveredManifests).toContain('valid.yaml');
    expect(report.ExplorationTrace.some((line) => line.includes('Skipping syntactically invalid manifest: broken.yaml'))).toBe(true);
    expect(report.driftDetected).toBe(false);
    expect(report.findings.some((finding) => finding.file === 'broken.yaml')).toBe(false);
  });

  it('TC-E2E-T2-F05-03: Circular filesystem symlink loop detection and avoidance', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kdm-investigator-'));
    try {
      await writeFile(join(root, 'Chart.yaml'), 'name: frontend\nversion: 1.0.0\n');
      await symlink(root, join(root, 'loop'), 'dir');
      await symlink(join(root, 'Chart.yaml'), join(root, 'linked.yaml'));
      const report = await CodebaseInvestigatorAgent.run({ workspaceRoot: root });
      expect(report.discoveredManifests).toEqual(['Chart.yaml']);
      expect(report.ExplorationTrace).toContain('Skipping symbolic link: loop');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('TC-E2E-T2-F05-04: Giant binary files in repository root skipped safely', async () => {
    const mockFiles = {
      'database.bin': '\x00\x01\x02\x03\x04BINARY_PAYLOAD',
      'archive.tar.gz': '\x1f\x8b\x08ARCHIVE_PAYLOAD',
      'deployment.yaml': 'apiVersion: apps/v1\nkind: Deployment\n',
      'Dockerfile': 'FROM node:20-alpine\n',
    };

    const report = await CodebaseInvestigatorAgent.run({ workspaceFiles: mockFiles });
    expect(report.discoveredManifests).toContain('deployment.yaml');
    expect(report.discoveredManifests).toContain('Dockerfile');
    expect(report.discoveredManifests).not.toContain('database.bin');
    expect(report.discoveredManifests).not.toContain('archive.tar.gz');
  });

});
