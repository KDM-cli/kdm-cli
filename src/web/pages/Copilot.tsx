import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { DEFAULT_SLASH_COMMANDS, SERVER_COMMANDS } from '../../agent/slash-commands';
import type { WebOptions } from '../../server/web-data';
import { usePoll, type ChatEntry, type ChatStart, type useCopilot } from '../hooks';
import { linkTo, plain } from '../model';
import { Prose } from '../parts';

/** Commands that only change this page. */
const PAGE_COMMANDS = ['/watch  Open the list of workloads', '/clear  Start this chat again', '/help  Show these commands'];
const HELP = [...DEFAULT_SLASH_COMMANDS.filter(({ command }) => SERVER_COMMANDS.includes(command))
  .map(({ command, usage, description }) => (usage ?? command) + '  ' + description), ...PAGE_COMMANDS].join('\n');
const LINE_TONES: Record<string, string> = { '+': 'added', '-': 'removed' };

/** Suggested first questions for what the chat is about. */
function suggestions(query: URLSearchParams): string[] {
  if (query.get('scan')) return ['What should I fix first?', 'What evidence is missing?', '/rescan'];
  if (query.get('kind') === 'container') return ['Why did this container stop or restart?'];
  return query.get('name') ? ['/analyze', 'Why is this Pod failing?'] : ['How do Pods differ from containers?', '/health', '/analyze', '/pods', '/containers', '/investigate'];
}

/** Turns the address into the scope of a new chat. */
export function chatScope(query: URLSearchParams): Pick<ChatStart, 'target' | 'scanId'> {
  const [kind, name, namespace, scan] = ['kind', 'name', 'namespace', 'scan'].map(key => query.get(key) ?? undefined);
  if (scan) return { scanId: scan };
  return name ? { target: { kind, name, ...(namespace && { namespace }) } } : {};
}

/** Proposed manifest changes. Copilot only shows them. */
const Diff = ({ text }: { text: string }) => (
  <pre className="excerpt diff" aria-label="Suggested change">{text.split('\n').map((line, index) => <span key={index} className={LINE_TONES[line[0]]}>{line + '\n'}</span>)}</pre>
);

const NAMES: Record<ChatEntry['from'], string> = { user: 'You', copilot: 'Copilot', failure: 'Copilot could not answer' };

const Entry = ({ entry: { from, text, diff } }: { entry: ChatEntry }) => (
  <li className={'entry ' + from}>
    <strong>{NAMES[from]}</strong>
    <Prose text={plain(text)} />
    {diff && <Diff text={diff} />}
  </li>
);

/** Text box. Enter sends and Shift+Enter starts a new line. */
function Composer({ busy, send, stop }: { busy: boolean; send: (prompt: string) => void; stop: () => void }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState('');
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (busy || !draft.trim()) return;
    send(draft.trim());
    setDraft('');
    input.current?.focus();
  };
  const press = (event: KeyboardEvent) => {
    // Enter also confirms a word in Japanese, Chinese and Korean input. That must not send the message.
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };
  return (
    <form className="composer" onSubmit={submit}>
      <textarea ref={input} aria-label="Message" rows={2} value={draft} maxLength={8192} onChange={event => setDraft(event.target.value)} onKeyDown={press} placeholder="Ask Copilot anything or type /help" autoFocus />
      {busy ? <button type="button" onClick={stop}>Stop</button> : <button type="submit" className="primary" disabled={!draft.trim()}>Send</button>}
    </form>
  );
}

interface SetupProps { options?: WebOptions; backend: string; anonymize: boolean; locked: boolean; setBackend: (name: string) => void; setAnonymize: (on: boolean) => void }

/** Choices for a new chat. They are fixed once it has started. */
const Setup = ({ options, backend, anonymize, locked, setBackend, setAnonymize }: SetupProps) => {
  const { providers = [], defaultProvider } = options ?? {};
  const providerLabel = (name: string) => {
    const model = providers.find(provider => provider.name === name)?.model;
    return model ? name + ' · ' + model : name;
  };
  return (
    <>
      <label>AI provider<select value={backend} disabled={locked} onChange={event => setBackend(event.target.value)}>
        <option value="">Default{defaultProvider && ' · ' + providerLabel(defaultProvider)}</option>
        {providers.map(({ name }) => <option key={name} value={name}>{providerLabel(name)}</option>)}
        {!providers.some(({ name }) => name === 'ollama') && <option value="ollama">Ollama on this computer</option>}
      </select></label>
      <label className="check"><input type="checkbox" checked={anonymize} disabled={locked} onChange={event => setAnonymize(event.target.checked)} />Hide resource names in reports</label>
    </>
  );
};

/** Says what the chat is limited to, and suggests first questions. */
function Opening({ about, started, send }: { about: URLSearchParams; started: boolean; send: (prompt: string) => void }) {
  const topic = about.get('name') ?? (about.get('scan') && 'your last report');
  const subject = topic && <p>This chat is about <strong>{topic}</strong>.</p>;
  if (started) return subject;
  return (
    <div className="starters">
      {subject}
      <div className="toolbar">{suggestions(about).map(text => <button key={text} type="button" onClick={() => send(text)}>{text}</button>)}</div>
    </div>
  );
}

interface Props extends ReturnType<typeof useCopilot> { query: URLSearchParams }

/** Chat about the cluster, a workload or a report. */
export function Copilot({ query, chat, ask, stop, reset, note, backend, setBackend, anonymize, setAnonymize }: Props) {
  const { data: options, error } = usePoll<WebOptions>('/api/options', 60);
  const messages = useRef<HTMLDivElement>(null);
  const subject = query.toString();
  const about = new URLSearchParams(chat.subject);
  const started = chat.entries.length > 0;
  // An address without a subject returns to the open chat.
  useEffect(() => { if (subject && subject !== chat.subject) reset(subject); }, [subject]);
  useEffect(() => {
    const view = messages.current;
    if (view) view.scrollTop = view.scrollHeight;
  }, [chat.entries.length, chat.working]);
  const startOver = () => {
    reset('');
    location.hash = linkTo('copilot');
  };
  const shortcuts: Record<string, () => void> = {
    '/help': () => note('/help', HELP),
    '/clear': () => reset(chat.subject),
    '/watch': () => { location.hash = linkTo('workloads'); },
  };
  const send = (prompt: string) => {
    if (Object.hasOwn(shortcuts, prompt)) return shortcuts[prompt]();
    void ask(prompt, chat.id, { ...(backend && { backend }), anonymize, ...chatScope(about) });
  };
  return (
    <div className="chat">
      <header className="page-heading">
        <h1>Copilot</h1>
        {(started || chat.subject) && <button type="button" onClick={startOver}>New chat</button>}
      </header>
      <div className="toolbar">
        <Setup options={options} backend={backend} anonymize={anonymize} locked={Boolean(chat.id || chat.working)} setBackend={setBackend} setAnonymize={setAnonymize} />
      </div>
      {error && <p role="alert">Could not load AI providers. {error.message}</p>}
      {options?.providers.length === 0 && backend !== 'ollama' && (
        <p className="quiet">Select local Ollama or <a href={linkTo('settings')}>add an AI provider</a> to chat. You can run /pods and /health without AI.</p>
      )}
      <div className="conversation" ref={messages}>
        <Opening about={about} started={started} send={send} />
        <ol className="entries" aria-live="polite">{chat.entries.map((entry, index) => <Entry key={index} entry={entry} />)}</ol>
        {chat.working && <p role="status"><span className="spinner" aria-hidden="true" /> Running {chat.working}…</p>}
      </div>
      <Composer key={chat.subject + (started ? 'active' : 'empty')} busy={Boolean(chat.working)} send={send} stop={stop} />
    </div>
  );
}
