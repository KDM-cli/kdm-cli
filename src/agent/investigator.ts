import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createTwoFilesPatch } from 'diff';
import { isMap, isScalar, isSeq, parseAllDocuments, type YAMLMap } from 'yaml';
import type {
  AgentDefinition,
  AgentContext,
  CodebaseFindingItem,
  CodebaseRelevantLocation,
  CodebaseInvestigationReport,
} from './types.js';

const execFileAsync = promisify(execFile);

// ─── Input & Output Schemas ──────────────────────────────────────────────────

export const CodebaseInvestigatorInputSchema = z.object({
  objective: z.string().optional().describe('High-level goal or incident description'),
  prompt: z.string().optional().describe('Delegation prompt string'),
  workspaceRoot: z.string().optional().describe('Directory path of local workspace root'),
  workspaceFiles: z
    .record(z.string())
    .optional()
    .describe('In-memory virtual file map for testing or isolated executions'),
  liveClusterState: z
    .object({
      podName: z.string().optional(),
      workloadName: z.string().optional(),
      namespace: z.string().optional(),
      memoryLimit: z.string().optional(),
      containerName: z.string().optional(),
      secretKeys: z.record(z.array(z.string())).optional().describe('Observed key names by Secret name in the supplied namespace'),
      cpuLimit: z.string().optional(),
      exitCode: z.number().optional(),
      errorLog: z.string().optional(),
    })
    .optional(),
});

export type CodebaseInvestigatorInput = z.infer<typeof CodebaseInvestigatorInputSchema>;

export const CodebaseFindingItemSchema = z.object({
  file: z.string(),
  issue: z.string(),
  recommendation: z.string(),
  patch: z.string().optional(),
});

export const CodebaseRelevantLocationSchema = z.object({
  FilePath: z.string(),
  Reasoning: z.string(),
  KeySymbols: z.array(z.string()),
  LineNumber: z.number().optional(),
  Snippet: z.string().optional(),
});

export const CodebaseInvestigationReportSchema = z.object({
  // gemini-cli compatibility fields
  SummaryOfFindings: z.string(),
  ExplorationTrace: z.array(z.string()),
  RelevantLocations: z.array(CodebaseRelevantLocationSchema),
  // KDM SRE compatibility fields
  discoveredManifests: z.array(z.string()),
  findings: z.array(CodebaseFindingItemSchema),
  driftDetected: z.boolean(),
});

// ─── Constants & Utility Functions ───────────────────────────────────────────

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.ico',
  '.svg',
  '.tar',
  '.gz',
  '.zip',
  '.bin',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.jar',
  '.war',
  '.class',
  '.pyc',
  '.iso',
  '.pdf',
]);

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.cache',
  '.agents',
]);

export function parseMemoryBytes(memStr: string): number {
  const match = memStr.trim().match(/^(\d+(?:\.\d+)?)\s*([KMGTP]i?|B)?$/i);
  if (!match) return 0;
  const num = parseFloat(match[1]);
  const unit = (match[2] || 'B').toUpperCase();
  switch (unit) {
    case 'KI':
    case 'K':
      return num * 1024;
    case 'MI':
    case 'M':
      return num * 1024 * 1024;
    case 'GI':
    case 'G':
      return num * 1024 * 1024 * 1024;
    case 'TI':
    case 'T':
      return num * 1024 * 1024 * 1024 * 1024;
    default:
      return num;
  }
}

export function isBinaryFile(filename: string): boolean {
  const lower = filename.toLowerCase();
  for (const ext of BINARY_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

export function isManifestFile(filename: string): boolean {
  if (isBinaryFile(filename)) return false;
  const base = path.basename(filename);
  if (base.endsWith('.yaml') || base.endsWith('.yml')) return true;
  if (base === 'Dockerfile' || base.includes('Dockerfile') || base.endsWith('.dockerfile'))
    return true;
  if (base === 'Chart.yaml' || base === 'values.yaml') return true;
  return false;
}

function getManifestContainers(document: YAMLMap): YAMLMap[] {
  const containers = [
    ['spec', 'containers'],
    ['spec', 'template', 'spec', 'containers'],
    ['spec', 'jobTemplate', 'spec', 'template', 'spec', 'containers'],
  ].map(keys => document.getIn(keys, true)).find(isSeq);
  return containers?.items.filter(isMap) ?? [];
}

type LiveState = CodebaseInvestigatorInput['liveClusterState'];

function getWorkloadMemory(root: YAMLMap, container: YAMLMap, count: number, liveState: LiveState) {
  if (!liveState?.memoryLimit) return undefined;
  const target = liveState.workloadName ?? liveState.podName;
  if (target && target !== root.getIn(['metadata', 'name'])) return undefined;
  if (liveState.namespace && liveState.namespace !== (root.getIn(['metadata', 'namespace']) ?? 'default')) return undefined;
  const sameContainer = liveState.containerName
    ? liveState.containerName === container.get('name')
    : count === 1;
  return sameContainer ? liveState.memoryLimit : undefined;
}

// ─── CodebaseInvestigatorAgent Implementation ────────────────────────────────

export class CodebaseInvestigatorAgent {
  static readonly NAME = 'CodebaseInvestigatorAgent';
  static readonly name = 'CodebaseInvestigatorAgent';
  static readonly DISPLAY_NAME = 'Codebase Investigator Agent';
  static readonly DESCRIPTION =
    'Specialized agent that inspects local workspace manifests (Helm charts, Dockerfiles, YAML manifests, code files) during incidents to trace errors, detect configuration drift, and generate remediation patches.';

  /**
   * Main execution method. Supports both real workspace filesystem and in-memory virtual files.
   */
  static async run(input: CodebaseInvestigatorInput): Promise<CodebaseInvestigationReport> {
    const trace: string[] = [];
    const relevantLocations: CodebaseRelevantLocation[] = [];
    const findings: CodebaseFindingItem[] = [];
    let driftDetected = false;

    // 1. Resolve workspace files (virtual mock or real filesystem)
    const fileEntries = await this.resolveFiles(input, trace);
    const discoveredManifests = fileEntries.manifestPaths;

    trace.push(`Discovered ${discoveredManifests.length} manifest files in workspace`);

    if (discoveredManifests.length === 0) {
      return {
        SummaryOfFindings: 'No relevant configuration or manifest files discovered in workspace.',
        ExplorationTrace: trace,
        RelevantLocations: [],
        discoveredManifests: [],
        findings: [
          {
            file: 'none',
            issue: 'No relevant configuration or manifest files discovered in workspace',
            recommendation: 'Verify workspace directory contains Helm charts or manifests',
          },
        ],
        driftDetected: false,
      };
    }

    // 2. Pattern matching and discrepancy detection
    for (const filePath of discoveredManifests) {
      const content = fileEntries.contents[filePath];
      if (!content) continue;

      const isYaml = /\.ya?ml$/.test(filePath);
      const documents = isYaml ? parseAllDocuments(content) : [];
      if (documents.some(document => document.errors.length)) {
        trace.push(`Skipping syntactically invalid manifest: ${filePath}`);
        continue;
      }

      const roots = documents.flatMap(({ contents }) => isMap(contents) ? [contents] : []);
      const jvmFindings = isYaml
        ? roots.flatMap(root => {
            if (/^values(?:[-.][\w-]+)?\.ya?ml$/i.test(path.basename(filePath))) {
              return [this.checkJvmHeapLimit(filePath, content, undefined, root)];
            }
            const containers = getManifestContainers(root);
            return containers.map(container => this.checkJvmHeapLimit(
              filePath, content, getWorkloadMemory(root, container, containers.length, input.liveClusterState), container
            ));
          })
        : [this.checkJvmHeapLimit(filePath, content, input.liveClusterState?.memoryLimit)];
      const secretFindings = roots.flatMap(root =>
        this.checkSecretKeyReferences(filePath, root, input.liveClusterState)
      );
      for (const result of [...jvmFindings, ...secretFindings]) {
        if (!result) continue;
        driftDetected = true;
        findings.push(result.finding);
        relevantLocations.push(result.location);
      }
    }

    // 3. Optional Git History Check for affected manifests
    if (input.workspaceRoot && findings.length > 0 && findings[0].file !== 'none') {
      await this.enrichWithGitHistory(findings[0].file, input.workspaceRoot, trace);
    }

    const summary = driftDetected
      ? `Identified ${findings.length} configuration drift / resource discrepancies across workspace manifests.`
      : 'All inspected workspace manifests align with expected configurations.';

    return {
      SummaryOfFindings: summary,
      ExplorationTrace: trace,
      RelevantLocations: relevantLocations,
      discoveredManifests,
      findings,
      driftDetected,
    };
  }

  /**
   * Evaluates JVM heap (-Xmx) against container memory limits and generates unified diff patch.
   */
  private static checkJvmHeapLimit(
    filePath: string,
    content: string,
    observedLimit?: string,
    container?: YAMLMap
  ) {
    const containerContent = container?.range ? content.slice(container.range[0], container.range[1]) : content;
    const jvmMatch = containerContent.match(/-Xmx([0-9]+[kmgKMG]?)/);
    if (!jvmMatch) return null;

    const heapStr = jvmMatch[1];
    const heapBytes = parseMemoryBytes(heapStr);

    const memory = container?.getIn(['resources', 'limits', 'memory'], true);
    const manifestLimit = isScalar(memory) ? String(memory.value) : undefined;
    const liveLimit = observedLimit || manifestLimit;
    if (!liveLimit) return null;
    const limitBytes = parseMemoryBytes(liveLimit);

    if (limitBytes > 0 && heapBytes > limitBytes) {
      const recommendedLimitMi = Math.max(1024, Math.ceil(Math.max(heapBytes * 1.33, parseMemoryBytes(manifestLimit ?? '')) / (1024 * 1024)));
      const targetLimitStr = `${recommendedLimitMi}Mi`;

      const range = isScalar(memory) ? memory.range : undefined;
      const patch = range && parseMemoryBytes(manifestLimit ?? '') < recommendedLimitMi * 1024 * 1024
        ? createTwoFilesPatch(filePath, `${filePath}.patched`, content,
          content.slice(0, range[0]) + targetLimitStr + content.slice(range[1]))
        : undefined;

      return {
        finding: {
          file: filePath,
          issue: `Configured JVM heap (-Xmx${heapStr}) exceeds container cgroup memory limit (${liveLimit}).`,
          recommendation: `Increase the container memory limit to ${targetLimitStr} or lower the JVM heap to leave room for non-heap memory.`,
          patch,
        },
        location: {
          FilePath: filePath,
          Reasoning: `Specifies JVM heap (-Xmx${heapStr}) exceeding cgroup limit (${liveLimit})`,
          KeySymbols: ['JAVA_OPTS', '-Xmx', 'memory'],
        },
      };
    }
    return null;
  }

  /**
   * Compares manifest references to observed Secret key names without reading values.
   */
  private static checkSecretKeyReferences(
    filePath: string,
    document: YAMLMap,
    liveState?: CodebaseInvestigatorInput['liveClusterState']
  ) {
    const namespace = document.getIn(['metadata', 'namespace']) ?? liveState?.namespace ?? 'default';
    if (!liveState?.secretKeys || namespace !== (liveState.namespace ?? 'default')) return [];
    const secretKeys = liveState.secretKeys;
    const envLists = getManifestContainers(document).flatMap(container => {
      const env = container.getIn(['env'], true);
      return isSeq(env) ? [env] : [];
    });
    const refs = envLists.flatMap(env => env.items.filter(isMap).map(entry =>
      entry.getIn(['valueFrom', 'secretKeyRef'], true)
    )).filter(isMap);
    return refs.flatMap(ref => {
      const name = ref.get('name');
      const key = ref.get('key');
      if (typeof name !== 'string' || typeof key !== 'string' || ref.get('optional') === true
        || !Object.hasOwn(secretKeys, name) || secretKeys[name].includes(key)) return [];
      return [{
        finding: {
          file: filePath,
          issue: `Secret ${name} in namespace ${namespace} does not provide the referenced key ${key}.`,
          recommendation: `Add the expected key ${key} or update secretKeyRef to the intended key in ${name}.`,
        },
        location: {
          FilePath: filePath,
          Reasoning: `Requests missing Secret key ${key}`,
          KeySymbols: ['secretKeyRef', name, key],
        },
      }];
    });
  }

  /**
   * Discovers manifests while enforcing boundary guards: symlink cycle prevention,
   * binary file skipping, directory exclusions, and EACCES error handling.
   */
  private static async resolveFiles(
    input: CodebaseInvestigatorInput,
    trace: string[]
  ): Promise<{ manifestPaths: string[]; contents: Record<string, string> }> {
    if (input.workspaceFiles) {
      const paths = Object.keys(input.workspaceFiles);
      const manifestPaths = paths.filter((f) => isManifestFile(f));
      return { manifestPaths, contents: input.workspaceFiles };
    }

    const rootDir = input.workspaceRoot || process.cwd();
    const manifestPaths: string[] = [];
    const contents: Record<string, string> = {};
    const visitedPaths = new Set<string>();

    const scanDir = async (dir: string) => {
      let realDir: string;
      try {
        realDir = fs.realpathSync(dir);
      } catch (err: any) {
        trace.push(`Warning: could not resolve path ${dir}: ${err.message}`);
        return;
      }

      if (visitedPaths.has(realDir)) {
        trace.push(`Cycle detected, skipping visited directory: ${realDir}`);
        return;
      }
      visitedPaths.add(realDir);

      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch (err: any) {
        trace.push(`Permission/read error on ${dir}: ${err.message}`);
        return;
      }

      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        const relPath = path.relative(rootDir, fullPath);

        if (entry.isDirectory()) {
          if (!IGNORED_DIRS.has(entry.name)) {
            await scanDir(fullPath);
          }
        } else if (entry.isSymbolicLink()) {
          trace.push(`Skipping symbolic link: ${relPath}`);
        } else if (entry.isFile() && isManifestFile(entry.name)) {
          try {
            const fileContent = await fs.promises.readFile(fullPath, 'utf8');
            manifestPaths.push(relPath);
            contents[relPath] = fileContent;
          } catch (err: unknown) {
            trace.push(`Read error skipping file ${relPath}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
    };

    try {
      await scanDir(rootDir);
    } catch (err: any) {
      trace.push(`Failed scanning directory ${rootDir}: ${err.message}`);
    }

    return { manifestPaths, contents };
  }

  private static async enrichWithGitHistory(file: string, rootDir: string, trace: string[]) {
    try {
      const { stdout } = await execFileAsync('git', ['log', '-n', '3', '--oneline', file], {
        cwd: rootDir,
        timeout: 2000,
      });
      if (stdout.trim()) {
        trace.push(`Recent git commits for ${file}:\n${stdout.trim()}`);
      }
    } catch {
      // Git unavailable or file untracked — proceed cleanly
    }
  }

  /**
   * Factory returning standard AgentDefinition for AgentRegistry registration.
   */
  static toDefinition(): AgentDefinition<CodebaseInvestigatorInput, CodebaseInvestigationReport> {
    return {
      name: this.NAME,
      description: this.DESCRIPTION,
      inputSchema: CodebaseInvestigatorInputSchema,
      outputSchema: CodebaseInvestigationReportSchema,
      run: async (input: CodebaseInvestigatorInput, _context?: AgentContext) => {
        return this.run(input);
      },
    };
  }
}
