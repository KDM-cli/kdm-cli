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
    .record(z.string(), z.string())
    .optional()
    .describe('In-memory virtual file map for testing or isolated executions'),
  liveClusterState: z
    .object({
      podName: z.string().optional(),
      workloadName: z.string().optional(),
      namespace: z.string().optional(),
      memoryLimit: z.string().optional(),
      containerName: z.string().optional(),
      secretKeys: z.record(z.string(), z.array(z.string())).optional().describe('Observed key names by Secret name in the supplied namespace'),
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
  '.png', '.jpg', '.jpeg', '.gif', '.ico', '.svg', '.tar', '.gz', '.zip',
  '.bin', '.exe', '.dll', '.so', '.dylib', '.jar', '.war', '.class', '.pyc', '.iso', '.pdf',
]);

const IGNORED_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', '.cache', '.agents',
]);

export function parseMemoryBytes(memStr: string): number {
  const match = memStr.trim().match(/^(\d+(?:\.\d+)?)\s*([KMGTP]i?|B)?$/i);
  if (!match) return 0;
  const powers = new Map([['K', 1], ['M', 2], ['G', 3], ['T', 4]]);
  const unit = (match[2] ?? 'B')[0].toUpperCase();
  return Number(match[1]) * 1024 ** (powers.get(unit) ?? 0);
}

const K8S_QUANTITY_POWERS = new Map([['K', 1], ['M', 2], ['G', 3], ['T', 4], ['P', 5]]);

function computeQuantityMultiplier(unitChar?: string, binaryFlag?: string): number {
  if (!unitChar) return 1;
  if (unitChar === 'm' && !binaryFlag) return 0.001;
  const base = binaryFlag ? 1024 : 1000;
  return base ** (K8S_QUANTITY_POWERS.get(unitChar.toUpperCase()) ?? 0);
}

export function parseKubernetesQuantityBytes(memStr: string): number {
  const match = memStr.trim().match(/^(\d+(?:\.\d+)?)\s*([kKmMgGtTpP])?(i)?(?:B)?$/);
  if (!match) return 0;
  return Number(match[1]) * computeQuantityMultiplier(match[2], match[3]);
}

export function isBinaryFile(filename: string): boolean {
  const lower = filename.toLowerCase();
  for (const ext of BINARY_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

export function isManifestFile(filename: string): boolean {
  return !isBinaryFile(filename) && /\.ya?ml$|Dockerfile|\.dockerfile$/.test(path.basename(filename));
}

function getManifestContainers(document: YAMLMap): YAMLMap[] {
  const containers = [
    ['spec', 'containers'],
    ['spec', 'template', 'spec', 'containers'],
    ['spec', 'jobTemplate', 'spec', 'template', 'spec', 'containers'],
  ].map((keys) => document.getIn(keys, true)).find(isSeq);
  return containers?.items.filter(isMap) ?? [];
}

type LiveState = CodebaseInvestigatorInput['liveClusterState'];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readManifest(target: { filename: string; relative: string; trace: string[] }) {
  try {
    return await fs.promises.readFile(target.filename, 'utf8');
  } catch (error) {
    target.trace.push(`Read error skipping file ${target.relative}: ${errorMessage(error)}`);
    return undefined;
  }
}

function selectTargetWorkloadName(ctx: { root: YAMLMap; liveState: NonNullable<LiveState> }): string | undefined {
  if (ctx.root.get('kind') === 'Pod') {
    return ctx.liveState.podName ?? ctx.liveState.workloadName;
  }
  return ctx.liveState.workloadName ?? ctx.liveState.podName;
}

function matchesWorkloadIdentity(ctx: { root: YAMLMap; liveState: NonNullable<LiveState> }): boolean {
  const { root, liveState } = ctx;
  const target = selectTargetWorkloadName(ctx);
  if (target && target !== root.getIn(['metadata', 'name'])) return false;
  if (liveState.namespace) {
    const manifestNs = root.getIn(['metadata', 'namespace']) ?? 'default';
    if (liveState.namespace !== manifestNs) return false;
  }
  return true;
}

function getWorkloadMemory(ctx: {
  root: YAMLMap;
  container: YAMLMap;
  count: number;
  liveState: LiveState;
}) {
  if (!ctx.liveState?.memoryLimit) return undefined;
  if (!matchesWorkloadIdentity({ root: ctx.root, liveState: ctx.liveState })) return undefined;
  if (ctx.liveState.containerName) {
    return ctx.liveState.containerName === ctx.container.get('name') ? ctx.liveState.memoryLimit : undefined;
  }
  return ctx.count === 1 ? ctx.liveState.memoryLimit : undefined;
}

function emptyWorkspaceReport(trace: string[]): CodebaseInvestigationReport {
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

function buildJvmPatch(ctx: {
  filePath: string;
  content: string;
  memory: unknown;
  recommendedLimitMi: number;
  manifestLimit?: string;
}): string | undefined {
  const range = isScalar(ctx.memory) ? ctx.memory.range : undefined;
  if (!range) return undefined;
  if (parseKubernetesQuantityBytes(ctx.manifestLimit ?? '') >= ctx.recommendedLimitMi * 1024 * 1024) return undefined;
  const patched = ctx.content.slice(0, range[0]) + `${ctx.recommendedLimitMi}Mi` + ctx.content.slice(range[1]);
  return createTwoFilesPatch(ctx.filePath, `${ctx.filePath}.patched`, ctx.content, patched);
}

function buildHeapFinding(ctx: {
  filePath: string;
  heapStr: string;
  liveLimit: string;
  targetLimitStr: string;
  patch?: string;
}) {
  return {
    finding: {
      file: ctx.filePath,
      issue: `Configured JVM heap (-Xmx${ctx.heapStr}) exceeds container cgroup memory limit (${ctx.liveLimit}).`,
      recommendation: `Increase the container memory limit to ${ctx.targetLimitStr} or lower the JVM heap to leave room for non-heap memory.`,
      patch: ctx.patch,
    },
    location: {
      FilePath: ctx.filePath,
      Reasoning: `Specifies JVM heap (-Xmx${ctx.heapStr}) exceeding cgroup limit (${ctx.liveLimit})`,
      KeySymbols: ['JAVA_OPTS', '-Xmx', 'memory'],
    },
  };
}

function checkMissingSecretRef(ctx: {
  ref: YAMLMap;
  filePath: string;
  namespace: string;
  secretKeys: Record<string, string[]>;
}) {
  const name = ctx.ref.get('name');
  const key = ctx.ref.get('key');
  if (typeof name !== 'string' || typeof key !== 'string') return null;
  if (ctx.ref.get('optional') === true) return null;
  if (!Object.hasOwn(ctx.secretKeys, name) || ctx.secretKeys[name].includes(key)) return null;
  return {
    finding: {
      file: ctx.filePath,
      issue: `Secret ${name} in namespace ${ctx.namespace} does not provide the referenced key ${key}.`,
      recommendation: `Add the expected key ${key} or update secretKeyRef to the intended key in ${name}.`,
    },
    location: {
      FilePath: ctx.filePath,
      Reasoning: `Requests missing Secret key ${key}`,
      KeySymbols: ['secretKeyRef', name, key],
    },
  };
}

function extractContainerSecretRefs(container: YAMLMap): YAMLMap[] {
  const env = container.getIn(['env'], true);
  if (!isSeq(env)) return [];
  return env.items
    .filter((entry): entry is YAMLMap => isMap(entry))
    .map((entry) => entry.getIn(['valueFrom', 'secretKeyRef'], true))
    .filter((ref): ref is YAMLMap => isMap(ref));
}

function collectSecretRefs(document: YAMLMap): YAMLMap[] {
  return getManifestContainers(document).flatMap(extractContainerSecretRefs);
}

function shouldEnrichGitHistory(ctx: {
  input: CodebaseInvestigatorInput;
  findings: CodebaseFindingItem[];
}): boolean {
  if (!ctx.input.workspaceRoot || !ctx.findings.length) return false;
  return ctx.findings[0].file !== 'none';
}

function resolveDelegatedInput(ctx: {
  input: CodebaseInvestigatorInput;
  context?: AgentContext;
}): CodebaseInvestigatorInput {
  const { input, context } = ctx;
  if (input.workspaceRoot || input.workspaceFiles) return input;
  if (!context || !context.cwd) return input;
  return { ...input, workspaceRoot: context.cwd };
}

function sliceContainerContent(ctx: { content: string; container?: YAMLMap }): string {
  const range = ctx.container ? ctx.container.range : undefined;
  return range ? ctx.content.slice(range[0], range[1]) : ctx.content;
}

function readContainerHeapSpec(ctx: { content: string; container?: YAMLMap }) {
  const jvmMatch = sliceContainerContent(ctx).match(/-Xmx([0-9]+[kmgKMG]?)/);
  if (!jvmMatch) return null;
  const memory = ctx.container ? ctx.container.getIn(['resources', 'limits', 'memory'], true) : undefined;
  const manifestLimit = isScalar(memory) ? String(memory.value) : undefined;
  return { heapStr: jvmMatch[1], memory, manifestLimit };
}

function computeRecommendedLimitMi(ctx: { heapBytes: number; manifestLimit?: string }): number {
  const desiredBytes = Math.max(ctx.heapBytes * 1.33, parseKubernetesQuantityBytes(ctx.manifestLimit ?? ''));
  return Math.max(1024, Math.ceil(desiredBytes / (1024 * 1024)));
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
    const fileEntries = await this.resolveFiles({ input, trace });
    const discoveredManifests = fileEntries.manifestPaths;

    trace.push(`Discovered ${discoveredManifests.length} manifest files in workspace`);
    if (discoveredManifests.length === 0) {
      return emptyWorkspaceReport(trace);
    }

    const { findings, relevantLocations } = this.inspectAllManifests({
      discoveredManifests,
      contents: fileEntries.contents,
      liveState: input.liveClusterState,
      trace,
    });

    if (shouldEnrichGitHistory({ input, findings })) {
      await this.enrichWithGitHistory({
        file: findings[0].file,
        rootDir: input.workspaceRoot!,
        trace,
      });
    }

    const driftDetected = findings.length > 0;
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

  private static inspectAllManifests(ctx: {
    discoveredManifests: string[];
    contents: Record<string, string>;
    liveState: LiveState;
    trace: string[];
  }) {
    const relevantLocations: CodebaseRelevantLocation[] = [];
    const findings: CodebaseFindingItem[] = [];
    const results = ctx.discoveredManifests.flatMap((file) =>
      this.inspectManifest({
        file,
        content: ctx.contents[file],
        liveState: ctx.liveState,
        trace: ctx.trace,
      })
    );
    for (const result of results) {
      findings.push(result.finding);
      relevantLocations.push(result.location);
    }
    return { findings, relevantLocations };
  }

  private static inspectManifest(ctx: {
    file: string;
    content: string;
    liveState: LiveState;
    trace: string[];
  }) {
    if (!ctx.content) return [];
    if (!/\.ya?ml$/.test(ctx.file)) {
      const finding = this.checkJvmHeapLimit({
        filePath: ctx.file,
        content: ctx.content,
        observedLimit: ctx.liveState?.memoryLimit,
      });
      return finding ? [finding] : [];
    }

    const documents = parseAllDocuments(ctx.content);
    if (documents.some((doc) => doc.errors.length)) {
      ctx.trace.push(`Skipping syntactically invalid manifest: ${ctx.file}`);
      return [];
    }
    return documents.flatMap(({ contents }) =>
      isMap(contents)
        ? this.inspectYaml({ file: ctx.file, content: ctx.content, document: contents, liveState: ctx.liveState })
        : []
    );
  }

  private static inspectYaml(ctx: {
    file: string;
    content: string;
    document: YAMLMap;
    liveState: LiveState;
  }) {
    const isValuesFile = /^values(?:[-.][\w-]+)?\.ya?ml$/i.test(path.basename(ctx.file));
    const containers = getManifestContainers(ctx.document);
    const jvmFindings = isValuesFile
      ? [this.checkJvmHeapLimit({ filePath: ctx.file, content: ctx.content, container: ctx.document })]
      : containers.map((container) =>
          this.checkJvmHeapLimit({
            filePath: ctx.file,
            content: ctx.content,
            observedLimit: getWorkloadMemory({
              root: ctx.document,
              container,
              count: containers.length,
              liveState: ctx.liveState,
            }),
            container,
          })
        );
    const secretFindings = this.checkSecretKeyReferences({
      filePath: ctx.file,
      document: ctx.document,
      liveState: ctx.liveState,
    });
    return [...jvmFindings.filter((finding) => finding !== null), ...secretFindings];
  }

  /** Compares a manifest's JVM heap with its container limit and proposes a scoped patch. */
  private static checkJvmHeapLimit(ctx: {
    filePath: string;
    content: string;
    observedLimit?: string;
    container?: YAMLMap;
  }) {
    const heapSpec = readContainerHeapSpec({ content: ctx.content, container: ctx.container });
    if (!heapSpec) return null;

    const liveLimit = ctx.observedLimit || heapSpec.manifestLimit;
    if (!liveLimit) return null;

    const heapBytes = parseMemoryBytes(heapSpec.heapStr);
    const limitBytes = parseKubernetesQuantityBytes(liveLimit);
    if (limitBytes <= 0) return null;
    if (heapBytes <= limitBytes) return null;

    const recommendedLimitMi = computeRecommendedLimitMi({
      heapBytes,
      manifestLimit: heapSpec.manifestLimit,
    });
    const targetLimitStr = `${recommendedLimitMi}Mi`;
    const patch = buildJvmPatch({
      filePath: ctx.filePath,
      content: ctx.content,
      memory: heapSpec.memory,
      recommendedLimitMi,
      manifestLimit: heapSpec.manifestLimit,
    });
    return buildHeapFinding({
      filePath: ctx.filePath,
      heapStr: heapSpec.heapStr,
      liveLimit,
      targetLimitStr,
      patch,
    });
  }

  /**
   * Compares manifest references to observed Secret key names without reading values.
   */
  private static checkSecretKeyReferences(ctx: {
    filePath: string;
    document: YAMLMap;
    liveState?: LiveState;
  }) {
    const namespace = String(ctx.document.getIn(['metadata', 'namespace']) ?? ctx.liveState?.namespace ?? 'default');
    const secretKeys = ctx.liveState?.secretKeys;
    if (!secretKeys || namespace !== (ctx.liveState?.namespace ?? 'default')) return [];

    return collectSecretRefs(ctx.document)
      .map((ref) => checkMissingSecretRef({ ref, filePath: ctx.filePath, namespace, secretKeys }))
      .filter((item) => item !== null);
  }

  /**
   * Discovers manifests while enforcing boundary guards: symlink cycle prevention,
   * binary file skipping, directory exclusions, and EACCES error handling.
   */
  private static async resolveFiles(ctx: {
    input: CodebaseInvestigatorInput;
    trace: string[];
  }): Promise<{ manifestPaths: string[]; contents: Record<string, string> }> {
    if (ctx.input.workspaceFiles) {
      const paths = Object.keys(ctx.input.workspaceFiles);
      return { manifestPaths: paths.filter(isManifestFile), contents: ctx.input.workspaceFiles };
    }

    const rootDir = ctx.input.workspaceRoot || process.cwd();
    const manifestPaths: string[] = [];
    const contents: Record<string, string> = {};
    await this.scanDirectory({ directory: rootDir, rootDir, manifestPaths, contents, trace: ctx.trace });
    return { manifestPaths, contents };
  }

  private static async scanDirectory(ctx: {
    directory: string;
    rootDir: string;
    manifestPaths: string[];
    contents: Record<string, string>;
    trace: string[];
  }): Promise<void> {
    const entries = await fs.promises.readdir(ctx.directory, { withFileTypes: true }).catch((error: unknown) => {
      ctx.trace.push(`Read error on ${ctx.directory}: ${errorMessage(error)}`);
      return [];
    });
    for (const entry of entries) {
      await this.processEntry({ ...ctx, entry });
    }
  }

  private static async processEntry(ctx: {
    entry: fs.Dirent;
    directory: string;
    rootDir: string;
    manifestPaths: string[];
    contents: Record<string, string>;
    trace: string[];
  }): Promise<void> {
    const filename = path.join(ctx.directory, ctx.entry.name);
    const relative = path.relative(ctx.rootDir, filename);
    if (ctx.entry.isSymbolicLink()) {
      ctx.trace.push(`Skipping symbolic link: ${relative}`);
      return;
    }
    if (ctx.entry.isDirectory()) {
      await this.scanChildDirectoryIfIncluded(ctx);
      return;
    }
    if (!ctx.entry.isFile() || !isManifestFile(ctx.entry.name)) return;
    const content = await readManifest({ filename, relative, trace: ctx.trace });
    if (content === undefined) return;
    ctx.manifestPaths.push(relative);
    ctx.contents[relative] = content;
  }

  private static async scanChildDirectoryIfIncluded(ctx: {
    entry: fs.Dirent;
    directory: string;
    rootDir: string;
    manifestPaths: string[];
    contents: Record<string, string>;
    trace: string[];
  }): Promise<void> {
    if (IGNORED_DIRS.has(ctx.entry.name)) return;
    await this.scanDirectory({
      directory: path.join(ctx.directory, ctx.entry.name),
      rootDir: ctx.rootDir,
      manifestPaths: ctx.manifestPaths,
      contents: ctx.contents,
      trace: ctx.trace,
    });
  }

  private static async enrichWithGitHistory(ctx: {
    file: string;
    rootDir: string;
    trace: string[];
  }) {
    try {
      const { stdout } = await execFileAsync('git', ['log', '-n', '3', '--oneline', ctx.file], {
        cwd: ctx.rootDir,
        timeout: 2000,
      });
      if (stdout.trim()) {
        ctx.trace.push(`Recent git commits for ${ctx.file}:\n${stdout.trim()}`);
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
      run: async (input: CodebaseInvestigatorInput, context?: AgentContext) => {
        return this.run(resolveDelegatedInput({ input, context }));
      },
    };
  }
}
