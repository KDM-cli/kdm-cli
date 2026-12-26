// SPDX-License-Identifier: Apache-2.0

const { buildBotContext, addLabels, updatePullRequest } = require('./helpers/api.cjs');
const { loadAutomationConfig } = require('./helpers/config-loader.cjs');

function detectType(title) {
  if (!title || typeof title !== 'string') return null;
  const upper = title.toUpperCase();

  const kdm = upper.match(/^\[KDM-[A-Z0-9-]+-(FIX|FEAT|REFACTOR)-\d+\]/)
    || upper.match(/^\[KDM-\d+-(FIX|FEAT|REFACTOR)\]/);
  if (kdm) {
    const map = { FIX: 'bugFix', FEAT: 'feature', REFACTOR: 'refactor' };
    return map[kdm[1]] || null;
  }

  const cc = title.match(/^(fix|feat|refactor)(\(|:)/i);
  if (cc) {
    const map = { fix: 'bugFix', feat: 'feature', refactor: 'refactor' };
    return map[cc[1].toLowerCase()] || null;
  }

  const plain = title.match(/^(fix|feature|refactor)\b/i);
  if (plain) {
    const map = { fix: 'bugFix', feature: 'feature', refactor: 'refactor' };
    return map[plain[1].toLowerCase()] || null;
  }

  return null;
}

function determineSize(totalChanges, sizeConfig) {
  for (const key of ['xs', 's', 'm', 'l', 'xl']) {
    const max = sizeConfig[key]?.maxChanges;
    if (max === null) return key;
    if (totalChanges <= max) return key;
  }
  return 'xl';
}

function matchGlobPattern(filepath, pattern) {
  const normPath = filepath.replace(/\\/g, '/');
  const normPat = pattern.replace(/\\/g, '/');

  let re = '';
  for (let i = 0; i < normPat.length; i++) {
    const ch = normPat[i];
    if (ch === '*' && normPat[i + 1] === '*') {
      re += '.*';
      i += normPat[i + 2] === '/' ? 2 : 1;
    } else if (ch === '*') {
      re += '[^/]*';
    } else if (ch === '?') {
      re += '[^/]';
    } else {
      re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp('^' + re + '$').test(normPath);
}

function detectModules(files, modulePaths) {
  const matched = new Set();
  for (const file of files) {
    for (const [pattern, mod] of Object.entries(modulePaths)) {
      if (matchGlobPattern(file.filename, pattern)) matched.add(mod);
    }
  }
  return Array.from(matched);
}

function calculateComplexity(fileCount, totalChanges, moduleCount) {
  return Math.round(fileCount * 2 + totalChanges / 50 + moduleCount * 5);
}

function determineComplexity(score, complexityConfig) {
  for (const key of ['easy', 'medium', 'complex']) {
    const max = complexityConfig[key]?.maxScore;
    if (max === null) return key;
    if (score <= max) return key;
  }
  return 'complex';
}

function buildPRIdentityTitle(title, module, typeKey, prNumber) {
  if (!module || !typeKey || !prNumber) return null;

  const typeMap = {
    bugFix: 'FIX',
    feature: 'FEAT',
    refactor: 'REFACTOR',
  };

  const type = typeMap[typeKey];
  if (!type) return null;

  const prefix = `[KDM-${module.toUpperCase()}-${type}-${prNumber}]`;

  const cleanedTitle = title
    .replace(/^\[KDM-(?:[A-Z0-9-]+-(?:FIX|FEAT|REFACTOR)-\d+|\d+-(?:FIX|FEAT|REFACTOR))\]\s*/i, '')
    .trim();

  return `${prefix} ${cleanedTitle}`.trim();
}

function matchesRun(pr, run) {
  return pr.state === 'open' && pr.head.repo?.id === run.head_repository.id &&
    pr.head.ref === run.head_branch && pr.head.sha === run.head_sha;
}

async function findRunPR(github, repo, run) {
  if (run?.event !== 'pull_request' || !run.head_repository?.owner?.login ||
      !run.head_repository.id || !run.head_branch || !run.head_sha) return;

  // GitHub can omit pull_requests for fork runs. Resolve the branch through
  // the base repository's API and never guess between multiple open PRs.
  if (run.pull_requests?.length) {
    return run.pull_requests.length === 1 ? run.pull_requests[0] : undefined;
  }
  const { data } = await github.rest.pulls.list({
    ...repo,
    state: 'open',
    head: `${run.head_repository.owner.login}:${run.head_branch}`,
    per_page: 100,
  });
  const matches = data.filter(pr => matchesRun(pr, run));
  return matches.length === 1 ? matches[0] : undefined;
}

async function labelPR({ github, context }) {
  const run = context.payload.workflow_run;
  if (context.eventName === 'workflow_run') {
    const pr = await findRunPR(github, context.repo, run);
    if (!pr) return console.log('[pr-labeler] No unique matching pull request. Skipping.');
    context = { repo: context.repo, eventName: 'pull_request', payload: { pull_request: pr } };
  }

  const botContext = buildBotContext({ github, context });
  const { owner, repo, number } = botContext;
  const { prLabels } = loadAutomationConfig();
  if (!prLabels) return console.log('[pr-labeler] No label configuration. Skipping.');

  const params = { owner, repo, pull_number: number };
  const { data: prData } = await github.rest.pulls.get(params);
  if (run && !matchesRun(prData, run)) {
    return console.log('[pr-labeler] PR closed or changed since the run was requested. Skipping.');
  }
  const title = prData.title;
  console.log(`[pr-labeler] Labeling PR #${number}`);
  const totalChanges = prData.additions + prData.deletions;
  const { data: files } = await github.rest.pulls.listFiles({ ...params, per_page: 100 });

  const labelsToAdd = [];

  const typeKey = detectType(title);
  if (typeKey && prLabels.type?.[typeKey]) {
    labelsToAdd.push(prLabels.type[typeKey]);
    console.log(`[pr-labeler] Type: ${typeKey} → ${prLabels.type[typeKey]}`);
  }

  if (prLabels.size) {
    const key = determineSize(totalChanges, prLabels.size);
    const label = prLabels.size[key]?.label;
    if (label) {
      labelsToAdd.push(label);
      console.log(`[pr-labeler] Size: ${key} (${totalChanges} changes) → ${label}`);
    }
  }

  let matchedModules = [];
  if (prLabels.modulePaths) {
    matchedModules = detectModules(files, prLabels.modulePaths);
    for (const mod of matchedModules) {
      const label = prLabels.module?.[mod];
      if (label) {
        labelsToAdd.push(label);
        console.log(`[pr-labeler] Module: ${mod} → ${label}`);
      }
    }
    if (matchedModules.length > 2) {
      labelsToAdd.push('multi-module');
      console.log('[pr-labeler] Multi-module indicator added');
    }
  }

  if (prLabels.complexity) {
    const score = calculateComplexity(files.length, totalChanges, matchedModules.length);
    const key = determineComplexity(score, prLabels.complexity);
    const label = prLabels.complexity[key]?.label;
    if (label) {
      labelsToAdd.push(label);
      console.log(`[pr-labeler] Complexity: ${key} (score ${score}) → ${label}`);
    }
  }

  const prModule = matchedModules[0];
  const newTitle = buildPRIdentityTitle(title, prModule, typeKey, number);

  if (newTitle && newTitle !== title) {
    console.log(`[pr-labeler] Updating PR title: "${newTitle}"`);

    const titleResult = await updatePullRequest(botContext, newTitle);

    if (!titleResult.success) throw new Error(titleResult.error);
  }

  if (labelsToAdd.length) {
    console.log(`[pr-labeler] Adding labels: ${labelsToAdd.join(', ')}`);
    const result = await addLabels(botContext, labelsToAdd);
    if (!result.success) throw new Error(result.error);
  } else {
    console.log('[pr-labeler] No labels to add.');
  }
}

module.exports = labelPR;
module.exports.rules = { detectType, determineSize, matchGlobPattern, detectModules, calculateComplexity, determineComplexity };
