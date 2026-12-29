import { useState } from 'react';
import type { WebSettings } from '../../server/web-settings';
import { parseHeaders } from '../model';
import { Dialog, Notice } from '../parts';
import { onSubmit, type SettingsProps } from './Settings';

type Provider = WebSettings['providers'][number];
type Backend = WebSettings['backends'][number];

const NUMBERS = [
  { key: 'temperature', label: 'Temperature (0 to 2)', step: 'any' }, { key: 'topP', label: 'Top P (up to 1)', step: 'any' },
  { key: 'topK', label: 'Top K', step: '1' }, { key: 'maxTokens', label: 'Maximum output tokens', step: '1' },
] as const;

/** Text of each form field. Numbers stay text, so that an empty field can mean the provider's default. */
type ProviderForm = Record<'model' | 'key' | 'baseUrl' | 'headers' | typeof NUMBERS[number]['key'], string>;

/** Builds the request. An empty key or header field keeps what is saved. */
export function toProvider(name: string, form: ProviderForm): object {
  const numbers = NUMBERS.map(({ key }) => [key, form[key].trim() ? Number(form[key]) : null]);
  return {
    name, model: form.model, baseUrl: form.baseUrl, ...Object.fromEntries(numbers),
    ...(form.key.trim() && { key: form.key }), ...(form.headers.trim() && { headers: parseHeaders(form.headers) }),
  };
}

interface EditorProps extends SettingsProps { backend: Backend; saved?: Provider; close: () => void }

/** Adds or edits one provider. */
function Editor({ backend, saved, busy, error, save, close }: EditorProps) {
  const [form, setForm] = useState<ProviderForm>({
    model: saved?.model ?? backend.model, key: '', baseUrl: saved?.baseUrl ?? '', headers: '', temperature: String(saved?.temperature ?? ''),
    topP: String(saved?.topP ?? ''), topK: String(saved?.topK ?? ''), maxTokens: String(saved?.maxTokens ?? ''),
  });
  const [problem, setProblem] = useState<string>();
  const [sent, setSent] = useState(false);
  const set = (key: keyof ProviderForm) => (event: { target: { value: string } }) => setForm(current => ({ ...current, [key]: event.target.value }));
  const submit = async () => {
    let request: object;
    try {
      request = toProvider(backend.name, form);
    } catch (reason) {
      return setProblem((reason as Error).message);
    }
    setProblem(undefined);
    setSent(true);
    if (await save('provider', request, backend.label + (saved ? ' was updated.' : ' was added.'))) close();
  };
  const refused = problem ?? (sent ? error : undefined);
  return (
    <Dialog title={(saved ? 'Edit ' : 'Add ') + backend.label} close={close}>
      {refused && <Notice title="Not saved" urgent>{refused}</Notice>}
      <form onSubmit={onSubmit(() => void submit())}>
        <label>Model<input value={form.model} onChange={set('model')} autoCapitalize="off" spellCheck={false} /></label>
        <label>API key<input type="password" value={form.key} onChange={set('key')} autoComplete="new-password" placeholder={saved?.hasKey ? 'Saved. Leave empty to keep it' : 'Not needed for Ollama'} /></label>
        <label>Base URL<input value={form.baseUrl} onChange={set('baseUrl')} placeholder="Provider default" autoCapitalize="off" spellCheck={false} /></label>
        <details>
          <summary>More options</summary>
          <div className="fields">{NUMBERS.map(({ key, label, step }) => (
            <label key={key}>{label}<input type="number" min="0" step={step} value={form[key]} onChange={set(key)} placeholder="Default" /></label>
          ))}</div>
          {saved && !saved.sampling && <p className="quiet">This model does not support temperature, Top P or Top K. KDM leaves them out.</p>}
          <label>Request headers, one Name=value per line<textarea rows={3} value={form.headers} onChange={set('headers')} spellCheck={false}
            placeholder={saved?.headers.length ? 'Saved: ' + saved.headers.join(', ') + '. Leave empty to keep them' : 'Name=value'} /></label>
        </details>
        <div className="toolbar"><button type="submit" className="primary" disabled={busy}>Save</button><button type="button" onClick={close}>Cancel</button></div>
      </form>
    </Dialog>
  );
}

/** Asks before a provider and its key are removed. */
const Removal = ({ backend, busy, save, close }: EditorProps) => (
  <Dialog title={'Remove ' + backend.label + '?'} close={close}>
    <p>KDM forgets its model, key and headers. You can add it again later.</p>
    <div className="toolbar">
      <button type="button" className="danger" disabled={busy} onClick={() => void save('provider/remove', { name: backend.name }, backend.label + ' was removed.').then(close)}>Remove</button>
      <button type="button" onClick={close} autoFocus>Cancel</button>
    </div>
  </Dialog>
);

/** AI providers and the council setting. */
export function Providers(props: SettingsProps) {
  const { settings: { backends, providers, defaultProvider, multiAgent }, busy, save } = props;
  const [open, setOpen] = useState<{ backend: Backend; remove?: boolean }>();
  const same = (a = '', b = '') => a.toLowerCase() === b.toLowerCase();
  const find = (name: string) => providers.find(provider => same(provider.name, name));
  const saved = backends.filter(({ name }) => find(name));
  const close = () => setOpen(undefined);
  const Window = open?.remove ? Removal : Editor;
  return (
    <section>
      <p>AI providers explain findings and answer Copilot. Keys are stored on this computer and are never sent to this page.</p>
      {!saved.length && <p><strong>No provider yet.</strong> Scans, fixes and logs work without one.</p>}
      <ul className="rows">{saved.map(backend => {
        const provider = find(backend.name)!;
        return (
          <li key={backend.name}>
            <span className="name">{backend.label}{same(defaultProvider, backend.name) && <em className="badge">Default</em>}<small>{provider.model} · {provider.hasKey ? 'key saved' : 'no key'}</small></span>
            <span className="actions">
              {backend.name !== 'noop' && !same(defaultProvider, backend.name) && <button type="button" className="link" disabled={busy} onClick={() => void save('provider/default', { name: backend.name }, backend.label + ' is now the default.')}>Make default</button>}
              <button type="button" className="link" onClick={() => setOpen({ backend })} aria-label={'Edit ' + backend.label}>Edit</button>
              <button type="button" className="link" onClick={() => setOpen({ backend, remove: true })} aria-label={'Remove ' + backend.label}>Remove</button>
            </span>
          </li>
        );
      })}</ul>
      <div className="toolbar"><label>Add a provider<select value="" onChange={event => setOpen({ backend: backends.find(({ name }) => name === event.target.value)! })}>
        <option value="" disabled>Choose a provider</option>
        {backends.filter(({ name }) => name !== 'noop' && !find(name)).map(({ name, label }) => <option key={name} value={name}>{label}</option>)}
      </select></label></div>
      <label className="check"><input type="checkbox" checked={multiAgent} disabled={busy} onChange={event => void save('council', { enabled: event.target.checked }, event.target.checked ? 'The council is on.' : 'The council is off.')} />
        Let the multi-agent council explain findings by default (needs Ollama)</label>
      {open && <Window {...props} backend={open.backend} saved={find(open.backend.name)} close={close} />}
    </section>
  );
}
