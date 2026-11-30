// SPDX-License-Identifier: Apache-2.0

const { getLogger } = require('./logger.cjs');
const { isSafeSearchToken, requireObject, requireNonEmptyString, requirePositiveInt } = require('./validation.cjs');

/**
 * Validates GitHub Action event context and normalizes owner, repo, number, and payload details.
 */
function buildBotContext({ github, context }) {
  requireObject(github, 'github');
  requireObject(context, 'context');
  requireObject(context.repo, 'context.repo');
  requireObject(context.payload, 'context.payload');

  const owner = context.repo.owner;
  const repo = context.repo.repo;
  requireNonEmptyString(owner, 'context.repo.owner');
  requireNonEmptyString(repo, 'context.repo.repo');
  if (!isSafeSearchToken(owner) || !isSafeSearchToken(repo)) {
    throw new Error('Bot context invalid: owner or repo contains invalid characters');
  }

  const base = { github, owner, repo };
  requireNonEmptyString(context.eventName, 'context.eventName');
  const eventType = context.eventName;
  const { payload } = context;
  let payloadPart;

  switch (eventType) {
    case 'pull_request':
    case 'pull_request_target':
    case 'pull_request_review': {
      const pr = payload.pull_request;
      requireObject(pr, 'context.payload.pull_request');
      requirePositiveInt(pr.number, 'pull_request.number');
      if (pr.user) {
        requireNonEmptyString(pr.user.login, 'pull_request.user.login');
        if (!isSafeSearchToken(pr.user.login)) {
          throw new Error('Bot context invalid: pull_request.user.login contains invalid characters');
        }
      }
      payloadPart = { number: pr.number, pr };
      break;
    }
    case 'issues':
    case 'issue_comment': {
      const issue = payload.issue;
      requireObject(issue, 'context.payload.issue');
      requirePositiveInt(issue.number, 'issue.number');
      payloadPart = { number: issue.number, issue };

      if (eventType === 'issue_comment') {
        const comment = payload.comment;
        requireObject(comment, 'context.payload.comment');
        requireObject(comment.user, 'context.payload.comment.user');
        requireNonEmptyString(comment.user.login, 'context.payload.comment.user.login');
        const isBot = comment.user.type === 'Bot';
        if (!isBot && !isSafeSearchToken(comment.user.login)) {
          throw new Error('Bot context invalid: comment.user.login contains invalid characters');
        }
        if (typeof comment.body !== 'string') {
          throw new Error('Bot context invalid: comment.body must be a string');
        }
        payloadPart = { ...payloadPart, comment, isBot };
      }
      break;
    }
    default:
      throw new Error(`Bot context invalid: unsupported event type "${eventType}"`);
  }
  return { ...base, eventType, ...payloadPart };
}

/**
 * Adds labels to the target issue or pull request.
 */
async function addLabels(botContext, labels) {
  if (!Array.isArray(labels)) return { success: false, error: 'labels must be an array' };
  try {
    for (let i = 0; i < labels.length; i++) requireNonEmptyString(labels[i], `labels[${i}]`);
    await botContext.github.rest.issues.addLabels({
      owner: botContext.owner,
      repo: botContext.repo,
      issue_number: botContext.number,
      labels,
    });
    getLogger().log(`Added labels: ${labels.join(', ')}`);
    return { success: true };
  } catch (error) {
    getLogger().error(`Could not add labels "${labels.join(', ')}": ${error.message}`);
    return { success: false, error: error.message };
  }
}

/**
 * Updates the pull request title.
 */
async function updatePullRequest(botContext, title) {
  try {
    requireNonEmptyString(title, 'title');

    await botContext.github.rest.pulls.update({
      owner: botContext.owner,
      repo: botContext.repo,
      pull_number: botContext.number,
      title,
    });

    getLogger().log(`Updated PR #${botContext.number} title`);
    return { success: true };
  } catch (error) {
    getLogger().error(
      `Could not update PR #${botContext.number} title: ${error.message}`,
    );
    return { success: false, error: error.message };
  }
}

module.exports = {
  buildBotContext,
  addLabels,
  updatePullRequest,
};
