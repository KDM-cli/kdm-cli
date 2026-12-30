import { z } from 'zod';
import { answerPrompt, registerInvestigator, type PromptContext, type TroubleshootTarget } from '../agent/copilot';
import { SERVER_COMMANDS } from '../agent/slash-commands';
import { resolveBackend } from '../analysis/analysis';
import { DiagnosticSession } from '../analysis/diagnostic-session';
import { interruptible } from '../kubernetes/deadline';
import { scans, type StreamTask } from './web-actions';
import { resourceName } from './web-data';
import { Recent, RequestError } from './web-request';

type Chat = Pick<PromptContext, 'backend' | 'options' | 'retained' | 'target' | 'history'> & { busy?: boolean };

const chats = new Recent<Chat>(10, 'This chat is no longer available. Start a new one.');

const targetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pod'), name: resourceName, namespace: resourceName }).strict(),
  z.object({ kind: z.literal('container'), name: resourceName }).strict(),
]);
const startSchema = z.object({
  backend: z.string().trim().min(1).max(100).optional(), anonymize: z.boolean().optional(),
  target: targetSchema.optional(), scanId: z.uuid().optional(),
}).strict();
const promptSchema = z.object({ prompt: z.string().trim().min(1).max(8192), chatId: z.uuid().optional(), start: startSchema.optional() }).strict();

/** Limits a chat to one workload, as the terminal does when Copilot is opened from a workload. */
function limitTo(target: z.infer<typeof targetSchema>): TroubleshootTarget {
  return target.kind === 'pod' ? { ...target, kind: 'Pod' } : { kind: 'Container', name: target.name, id: target.name };
}

/** Creates a chat. Its provider and scope cannot change later, because a report belongs to them. */
function startChat({ scanId, target, ...choice }: z.infer<typeof startSchema>): string {
  const scan = scanId === undefined ? undefined : scans.get(scanId);
  const options = { ...scan?.options, ...choice };
  options.backend ??= scan?.output.mode === 'council' ? 'ollama' : resolveBackend(options);
  return chats.add({
    options, backend: options.backend, history: [], target: target && limitTo(target),
    retained: { current: scan ? new DiagnosticSession(scan.output, options) : null },
  });
}

/**
 * Validates a prompt. The first one creates the chat.
 * @param input Prompt with a chat id, or with the settings of a new chat.
 * @returns The answer as a stream.
 */
export function copilotTask(input: unknown): StreamTask {
  const { prompt, chatId, start = {} } = promptSchema.parse(input);
  const [command, ...args] = prompt.split(/\s+/);
  if (command.startsWith('/') && !SERVER_COMMANDS.includes(command)) {
    throw new RequestError(400, `Unknown command '${command}'. Type /help for available commands.`);
  }
  const id = chatId ?? startChat(start);
  const chat = chats.get(id);
  const needsAI = !command.startsWith('/') || command === '/ask' ||
    (command === '/analyze' && ((typeof chat.target === 'object' && chat.target.kind === 'Container') || /^container\//i.test(args[0] ?? '')));
  if (needsAI && chat.backend.toLowerCase() === 'noop') {
    throw new RequestError(400, 'Choose an AI provider in Settings to chat.');
  }
  if (chat.busy) throw new RequestError(409, 'Copilot is still answering the previous question.');
  chat.busy = true;
  registerInvestigator();
  return async (send, signal) => {
    send({ type: 'chat', chatId: id });
    const progress = (name: string) => send({ type: 'progress', message: name });
    try {
      progress(command.startsWith('/') ? command.slice(1) : chat.backend);
      const context = { ...chat, prompt, args, signal, progress };
      // Once a scan is in scope, even a short follow-up must use its evidence and masking.
      const action = chat.retained.current && !command.startsWith('/') ? '/ask' : command;
      // AI providers cannot always be stopped. Do not keep the chat waiting for one that the user gave up on.
      send({ type: 'answer', ...await interruptible(signal, () => answerPrompt({ command: action, context })) });
    } finally {
      chat.busy = false;
    }
  };
}
