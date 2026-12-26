// SPDX-License-Identifier: Apache-2.0
// Run with node --test .github/scripts/verify-labeler.cjs. All GitHub calls are mocked.
const { test } = require('node:test');
const strict = require('node:assert/strict');
const labelPR = require('./pr-labeler.cjs');
const { loadAutomationConfig } = require('./helpers/config-loader.cjs');
const { prLabels } = loadAutomationConfig();
const { detectType, determineSize, matchGlobPattern, detectModules, calculateComplexity, determineComplexity } = labelPR.rules;

function assert(label, condition) {
  test(label, () => strict.ok(condition));
}

// ── Test detectType ──
assert('null title → null', detectType(null) === null);
assert('empty title → null', detectType('') === null);
assert('non-string title → null', detectType(123) === null);

assert('current KDM module prefix', detectType('[KDM-CLI-FIX-42] Fix crash') === 'bugFix');
assert('[KDM-1-FIX] → bugFix', detectType('[KDM-1-FIX] Fix crash') === 'bugFix');
assert('[KDM-42-FEAT] → feature', detectType('[KDM-42-FEAT] Add login') === 'feature');
assert('[KDM-7-REFACTOR] → refactor', detectType('[KDM-7-REFACTOR] Clean up') === 'refactor');

assert('fix: → bugFix', detectType('fix: handle null') === 'bugFix');
assert('feat(scope): → feature', detectType('feat(auth): add OAuth') === 'feature');
assert('refactor(core): → refactor', detectType('refactor(core): extract utils') === 'refactor');

assert('Fix → bugFix (plain)', detectType('Fix login bug') === 'bugFix');
assert('Feature → feature (plain)', detectType('Feature: dark mode') === 'feature');
assert('Refactor → refactor (plain)', detectType('Refactor utils') === 'refactor');

assert('docs: update readme → null (not in type map)', detectType('docs: update readme') === null);
assert('chore(deps): bump → null', detectType('chore(deps): bump') === null);

// ── Test determineSize ──
assert('0 changes → xs', determineSize(0, prLabels.size) === 'xs');
assert('5 changes → xs', determineSize(5, prLabels.size) === 'xs');
assert('9 changes → xs', determineSize(9, prLabels.size) === 'xs');
assert('10 changes → s', determineSize(10, prLabels.size) === 's');
assert('49 changes → s', determineSize(49, prLabels.size) === 's');
assert('50 changes → m', determineSize(50, prLabels.size) === 'm');
assert('199 changes → m', determineSize(199, prLabels.size) === 'm');
assert('200 changes → l', determineSize(200, prLabels.size) === 'l');
assert('499 changes → l', determineSize(499, prLabels.size) === 'l');
assert('500 changes → xl', determineSize(500, prLabels.size) === 'xl');
assert('9999 changes → xl', determineSize(9999, prLabels.size) === 'xl');

// ── Test matchGlobPattern ──
assert('src/commands/deploy.ts matches src/commands/**', matchGlobPattern('src/commands/deploy.ts', 'src/commands/**') === true);
assert('src/ui/pages/Home.tsx matches src/ui/**', matchGlobPattern('src/ui/pages/Home.tsx', 'src/ui/**') === true);
assert('src/utils/config.ts matches exact', matchGlobPattern('src/utils/config.ts', 'src/utils/config.ts') === true);
assert('src/utils/logger.ts matches exact', matchGlobPattern('src/utils/logger.ts', 'src/utils/logger.ts') === true);
assert('docs/README.md matches docs/**', matchGlobPattern('docs/README.md', 'docs/**') === true);
assert('src/utils/helper.ts matches src/**', matchGlobPattern('src/utils/helper.ts', 'src/**') === true);
assert('package.json does NOT match src/**', matchGlobPattern('package.json', 'src/**') === false);
assert('backslash normalized: src\\foo\\bar.ts matches src/**', matchGlobPattern('src\\foo\\bar.ts', 'src/**') === true);

// ── Test detectModules ──
const modulePaths = prLabels.modulePaths;
const files1 = [{ filename: 'src/commands/deploy.ts' }, { filename: 'src/utils/config.ts' }];
const mods1 = detectModules(files1, modulePaths);
assert('CLI command file detected as cli', mods1.includes('cli'));
assert('Config file detected as config', mods1.includes('config'));
assert('No spurious modules', mods1.length === 2);

// Since src/** catches everything, a file in src/ should also match cli
const files2 = [{ filename: 'src/commands/deploy.ts' }, { filename: 'src/ui/Home.tsx' }];
const mods2 = detectModules(files2, modulePaths);
assert('CLI + UI both detected', mods2.includes('cli') && mods2.includes('ui'));
assert('src/** also catches everything as cli', mods2.filter(m => m === 'cli').length === 1); // deduped

// ── Test calculateComplexity ──
assert('1 file, 10 changes, 0 modules → score 2', calculateComplexity(1, 10, 0) === 2);
assert('10 files, 500 changes, 3 modules → score 45', calculateComplexity(10, 500, 3) === 45);
assert('20 files, 1000 changes, 5 modules → score 85', calculateComplexity(20, 1000, 5) === 85);

// ── Test determineComplexity ──
assert('score 2 → easy', determineComplexity(2, prLabels.complexity) === 'easy');
assert('score 14 → easy', determineComplexity(14, prLabels.complexity) === 'easy');
assert('score 15 → medium', determineComplexity(15, prLabels.complexity) === 'medium');
assert('score 39 → medium', determineComplexity(39, prLabels.complexity) === 'medium');
assert('score 40 → complex', determineComplexity(40, prLabels.complexity) === 'complex');
assert('score 9999 → complex', determineComplexity(9999, prLabels.complexity) === 'complex');

const repo = { owner: 'upstream', repo: 'project' };
const head = { ref: 'fix/cli', sha: 'abc', repo: { id: 7 } };
const pull = { number: 42, state: 'open', head, title: 'fix: config', additions: 5, deletions: 3 };
const workflowRun = {
  event: 'pull_request', head_repository: { id: 7, owner: { login: 'fork' } },
  head_branch: head.ref, head_sha: head.sha, pull_requests: [],
};

async function simulate({ run = workflowRun, candidates = [pull], current = pull, files = ['src/utils/config.ts'] } = {}) {
  const writes = {};
  const github = { rest: {
    pulls: {
      list: async params => {
        strict.deepEqual(params, { ...repo, head: 'fork:fix/cli', state: 'open', per_page: 100 });
        return { data: candidates };
      },
      get: async params => {
        strict.deepEqual(params, { ...repo, pull_number: 42 });
        return { data: current };
      },
      listFiles: async () => ({ data: files.map(filename => ({ filename })) }),
      update: async params => { writes.title = params; },
    },
    issues: { addLabels: async params => { writes.labels = params; } },
  }};
  const context = { repo, eventName: 'workflow_run', payload: { workflow_run: run } };
  await labelPR({ github, context });
  return writes;
}

test('fork without a PR link gets the matching config and CLI labels', async () => {
  strict.deepEqual(await simulate(), {
    title: { ...repo, pull_number: 42, title: '[KDM-CONFIG-FIX-42] fix: config' },
    labels: { ...repo, issue_number: 42, labels: [
      'type: bug-fix', 'size: XS', 'module: config', 'module: cli', 'review: easy',
    ] },
  });
});

test('a linked PR uses its current title and file list', async () => {
  const { title, labels } = await simulate({
    run: { ...workflowRun, pull_requests: [{ number: 42 }] },
    candidates: [],
    current: { ...pull, title: 'feat(cli): deploy', additions: 120, deletions: 60 },
    files: ['src/commands/deploy.ts', 'src/monitor/health.ts', 'src/ui/status.tsx', 'docs/deploy.md'],
  });
  strict.equal(title.title, '[KDM-CLI-FEAT-42] feat(cli): deploy');
  strict.deepEqual(labels.labels, ['type: feature', 'size: M', 'module: cli', 'module: monitor',
    'module: ui', 'module: docs', 'multi-module', 'review: medium']);
});

test('legacy title and 500 changes get the refactor and XL labels', async () => {
  const { labels } = await simulate({
    current: { ...pull, title: '[KDM-10-REFACTOR] Rewrite parser', additions: 350, deletions: 150 },
    files: ['src/commands/run.ts', 'src/commands/build.ts', 'src/commands/deploy.ts',
      'src/utils/config.ts', 'src/utils/logger.ts', 'src/__tests__/parser.test.ts'],
  });
  strict.deepEqual(labels.labels, ['type: refactor', 'size: XL', 'module: cli', 'module: config',
    'module: logger', 'module: test', 'multi-module', 'review: complex']);
});

test('20 documentation changes get size S and leave an untyped title alone', async () => {
  const { title, labels } = await simulate({
    current: { ...pull, title: 'Update README', additions: 15, deletions: 5 },
    files: ['docs/README.md'],
  });
  strict.equal(title, undefined);
  strict.deepEqual(labels.labels, ['size: S', 'module: docs', 'review: easy']);
});

for (const [scenario, options] of Object.entries({
  'unrelated event': { run: { ...workflowRun, event: 'push' } },
  'deleted fork': { run: { ...workflowRun, head_repository: null } },
  'no matches': { candidates: [] },
  'multiple PR links': { run: { ...workflowRun, pull_requests: [{ number: 42 }, { number: 43 }] } },
  'ambiguous fork': { candidates: [pull, { ...pull, number: 43 }] },
  'closed PR': { current: { ...pull, state: 'closed' } },
  'updated commit': { current: { ...pull, head: { ...head, sha: 'def' } } },
  'different branch': { current: { ...pull, head: { ...head, ref: 'another' } } },
  'linked PR from another fork': {
    run: { ...workflowRun, pull_requests: [{ number: 42 }] },
    current: { ...pull, head: { ...head, repo: { id: 8 } } },
  },
})) {
  test('no writes for ' + scenario, async () => strict.deepEqual(await simulate(options), {}));
}
