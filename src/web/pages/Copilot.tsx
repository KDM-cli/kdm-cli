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
  return query.get('name') ? ['/analyze', 'Why is this Pod failing?'] : ['/health', '/analyze', '/pods', '/containers', '/investigate'];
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
  const [draft, setDraft] = useState('');
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (busy || !draft.trim()) return;
    send(draft.trim());
    setDraft('');
  };
  const press = (event: KeyboardEvent) => {
    // Enter also confirms a word in Japanese, Chinese and Korean input. That must not send the message.
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };
  return (
    <form className="composer" onSubmit={submit}>
      <label>Message<textarea rows={2} value={draft} maxLength={8192} onChange={event => setDraft(event.target.value)} onKeyDown={press} placeholder="Ask a question, or type /help" autoFocus /></label>
      {busy ? <button type="button" onClick={stop}>Stop</button> : <button type="submit" className="primary" disabled={!draft.trim()}>Send</button>}
    </form>
  );
}

interface SetupProps { options?: WebOptions; backend: string; anonymize: boolean; locked: boolean; setBackend: (name: string) => void; setAnonymize: (on: boolean) => void }

/** Choices for a new chat. They are fixed once it has started. */
const Setup = ({ options, backend, anonymize, locked, setBackend, setAnonymize }: SetupProps) => {
  const { providers = [], defaultProvider } = options ?? {};
  return (
    <>
      <label>AI provider<select value={backend} disabled={locked} onChange={event => setBackend(event.target.value)}>
        <option value="">Default{defaultProvider && ' (' + defaultProvider + ')'}</option>
        {providers.map(({ name }) => <option key={name} value={name}>{name}</option>)}
        {!providers.some(({ name }) => name === 'ollama') && <option value="ollama">Ollama on this computer</option>}
      </select></label>
      <label className="check"><input type="checkbox" checked={anonymize} disabled={locked} onChange={event => setAnonymize(event.target.checked)} />Hide resource names in reports from the AI</label>
    </>
  );
};

/** Says what the chat is limited to, and suggests first questions. */
function Opening({ about, started, send }: { about: URLSearchParams; started: boolean; send: (prompt: string) => void }) {
  const topic = about.get('name') ?? (about.get('scan') && 'your last report');
  const subject = topic && <p>This chat is about <strong>{topic}</strong>.</p>;
  if (started) return subject;
  return (
    <section className="starters pastel lavender">
      <h2>What do you want to know?</h2>
      {subject}
      <div className="toolbar">{suggestions(about).map(text => <button key={text} type="button" onClick={() => send(text)}>{text}</button>)}</div>
    </section>
  );
}

interface Props extends ReturnType<typeof useCopilot> { query: URLSearchParams }

/** Chat about the cluster, a workload or a report. */
export function Copilot({ query, chat, ask, stop, reset, note }: Props) {
  const { data: options } = usePoll<WebOptions>('/api/options', 60);
  const [backend, setBackend] = useState('');
  const [anonymize, setAnonymize] = useState(true);
  const end = useRef<HTMLDivElement>(null);
  const subject = query.toString();
  const about = new URLSearchParams(chat.subject);
  const started = chat.entries.length > 0;
  // An address without a subject returns to the open chat.
  useEffect(() => { if (subject && subject !== chat.subject) reset(subject); }, [subject]);
  useEffect(() => { if (started) end.current?.scrollIntoView({ block: 'end' }); }, [chat.entries.length]);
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
      <h1>Copilot</h1>
      <div className="toolbar">
        <Setup options={options} backend={backend} anonymize={anonymize} locked={started} setBackend={setBackend} setAnonymize={setAnonymize} />
        {(started || chat.subject) && <button type="button" onClick={startOver}>New chat</button>}
      </div>
      {options?.providers.length === 0 && <p className="quiet">Questions need an AI provider. <a href={linkTo('settings')}>Add one in Settings</a>. Commands such as /pods work without one.</p>}
      <Opening about={about} started={started} send={send} />
      <ol className="entries" aria-live="polite">{chat.entries.map((entry, index) => <Entry key={index} entry={entry} />)}</ol>
      {chat.working && <p role="status"><span className="spinner" aria-hidden="true" /> Running {chat.working}…</p>}
      <Composer busy={Boolean(chat.working)} send={send} stop={stop} />
      <div ref={end} />
    </div>
  );
}
