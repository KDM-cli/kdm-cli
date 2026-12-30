import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerPrompt } from '../agent/copilot';
import type { AnalysisOutput } from '../analysis/types';
import { scans, type StreamMessage } from '../server/web-actions';
import { copilotTask } from '../server/web-copilot';

vi.mock('../agent/copilot', () => ({ answerPrompt: vi.fn(async () => ({ text: 'answer' })), registerInvestigator: vi.fn() }));

afterEach(() => vi.clearAllMocks());

/** Sends a prompt and returns the messages the browser receives. */
async function ask(input: object, signal = new AbortController().signal) {
  const messages: StreamMessage[] = [];
  await copilotTask(input)(message => messages.push(message), signal);
  const [first] = messages;
  return { messages, chatId: first.type === 'chat' ? first.chatId : '' };
}
const context = () => vi.mocked(answerPrompt).mock.lastCall![0].context;

it('keeps the provider, scope and report of a chat between prompts', async () => {
  const target = { kind: 'pod', name: 'api', namespace: 'shop' };
  const { chatId, messages } = await ask({ prompt: '/analyze', start: { backend: 'groq', anonymize: true, target } });
  expect(messages.at(-1)).toEqual({ type: 'answer', text: 'answer' });
  const first = context();
  expect(first).toMatchObject({ backend: 'groq', options: { anonymize: true }, target: { ...target, kind: 'Pod' } });
  await ask({ prompt: 'why?', chatId, start: { backend: 'other' } });
  expect(context()).toMatchObject({ backend: 'groq', prompt: 'why?' });
  expect(context().retained).toBe(first.retained);
});

it('starts a chat about a report from this server', async () => {
  const output: AnalysisOutput = { status: 'OK', problems: 0, results: [], errors: [], analysisId: 'a1' };
  const scanId = scans.add({ output, options: { namespace: 'shop' } });
  await ask({ prompt: 'why?', start: { scanId, backend: 'groq' } });
  expect(context().retained.current?.report).toBe(output);
  expect(vi.mocked(answerPrompt).mock.lastCall![0].command).toBe('/ask');
  expect(() => copilotTask({ prompt: 'why?', start: { scanId: crypto.randomUUID() } })).toThrow('no longer available');
});

it('frees the chat at once when the user stops waiting', async () => {
  vi.mocked(answerPrompt).mockImplementationOnce(() => new Promise(() => {}));
  const abort = new AbortController();
  let chatId = '';
  const run = copilotTask({ prompt: 'slow' })(message => { if (message.type === 'chat') chatId = message.chatId; }, abort.signal);
  expect(() => copilotTask({ prompt: 'again', chatId })).toThrow('still answering');
  abort.abort();
  await expect(run).rejects.toThrow();
  expect((await ask({ prompt: 'again', chatId })).messages.at(-1)).toMatchObject({ type: 'answer' });
});

describe('refuses', () => {
  it.each([
    ['a canned answer from the test provider', { prompt: 'hello', start: { backend: 'noop' } }],
    ['an unknown command', { prompt: '/rm -rf' }], ['a command of the page', { prompt: '/quit' }], ['an empty prompt', { prompt: ' ' }],
    ['another chat', { prompt: 'a', chatId: crypto.randomUUID() }], ['a path as target', { prompt: 'a', start: { target: { kind: 'container', name: '../a' } } }],
  ])('%s', (_, input) => {
    expect(() => copilotTask(input)).toThrow();
    expect(answerPrompt).not.toHaveBeenCalled();
  });
});
