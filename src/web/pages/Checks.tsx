import { useState } from 'react';
import { onSubmit, type SettingsProps } from './Settings';

/** Adds a check that runs a program or calls an address. */
function CustomForm({ busy, save }: SettingsProps) {
  const [name, setName] = useState('');
  const [type, setType] = useState<'command' | 'url'>('command');
  const [value, setValue] = useState('');
  const submit = async () => {
    if (!await save('custom', { name, [type]: value }, name + ' was added. Turn it on above to include it in every scan.')) return;
    setName('');
    setValue('');
  };
  return (
    <form onSubmit={onSubmit(() => void submit())}>
      <div className="fields">
        <label>Name<input value={name} onChange={event => setName(event.target.value)} required autoCapitalize="off" spellCheck={false} /></label>
        <label>Type<select value={type} onChange={event => setType(event.target.value as 'command' | 'url')}><option value="command">Command on this computer</option><option value="url">Web address</option></select></label>
        <label>{type === 'command' ? 'Command' : 'Address'}<input value={value} onChange={event => setValue(event.target.value)} required autoCapitalize="off" spellCheck={false} placeholder={type === 'command' ? './checks/certificates.sh' : 'https://checks.example.com/run'} /></label>
      </div>
      {type === 'command' && <p className="quiet">KDM runs this command with your user account during each scan that uses it.</p>}
      <div className="toolbar"><button type="submit" disabled={busy || !name.trim() || !value.trim()}>Add custom check</button></div>
    </form>
  );
}

/** Checks of a normal scan, and custom checks. */
export function Checks(props: SettingsProps) {
  const { settings: { checks, activeChecks, customChecks }, busy, save } = props;
  const [active, setActive] = useState(activeChecks);
  const toggle = (name: string) => setActive(current => current.includes(name) ? current.filter(item => item !== name) : [...current, name]);
  const names = checks.map(({ name }) => name).filter(name => active.includes(name));
  return (
    <>
      <section>
        <h2>Checks in a normal scan</h2>
        <p className="quiet">{names.length} of {checks.length} selected. More checks make a scan slower.</p>
        <form onSubmit={onSubmit(() => void save('checks', { names }, 'The checks were saved.'))}>
          <div className="choices">{checks.map(({ name }) => (
            <label key={name} className="check"><input type="checkbox" checked={active.includes(name)} onChange={() => toggle(name)} />{name}</label>
          ))}</div>
          <div className="toolbar"><button type="submit" className="primary" disabled={busy || !names.length}>Save checks</button>{!names.length && <span>Keep at least one check.</span>}</div>
        </form>
      </section>
      <section>
        <h2>Custom checks</h2>
        <ul className="rows">{customChecks.map(({ name, command, url }) => (
          <li key={name}>
            <span className="name">{name}<small>{command ?? url}</small></span>
            <button type="button" className="link" disabled={busy} onClick={() => void save('custom/remove', { name }, name + ' was removed.')} aria-label={'Remove ' + name}>Remove</button>
          </li>
        ))}</ul>
        <CustomForm {...props} />
      </section>
    </>
  );
}
