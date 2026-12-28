import { useState } from 'react';
import { onSubmit, type SettingsProps } from './Settings';

const SERVICES = { none: 'Off', discord: 'Discord', email: 'Email' };

/** Where KDM sends alerts about failing workloads. */
export function Notifications({ settings: { notifications: saved }, busy, save }: SettingsProps) {
  const [service, setService] = useState(saved.service);
  const [webhook, setWebhook] = useState('');
  const [email, setEmail] = useState({ host: saved.host ?? '', port: String(saved.port ?? 587), user: saved.user ?? '', to: saved.to ?? '' });
  const [cooldown, setCooldown] = useState(String(saved.cooldown));
  const set = (key: keyof typeof email) => (event: { target: { value: string } }) => setEmail(current => ({ ...current, [key]: event.target.value }));
  const details = { none: {}, discord: webhook.trim() ? { webhook } : {}, email: { ...email, port: Number(email.port) } }[service];
  const submit = () => void save('notifications', { service, cooldown: Number(cooldown), ...details }, service === 'none' ? 'Alerts are off.' : 'Alerts were saved.').then(ok => { if (ok) setWebhook(''); });
  return (
    <section>
      <p>KDM sends an alert when a Pod or container fails while KDM is running.</p>
      <form onSubmit={onSubmit(submit)}>
        <div className="fields">
          <label>Send alerts to<select value={service} onChange={event => setService(event.target.value as typeof service)}>
            {Object.entries(SERVICES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          {service !== 'none' && <label>Seconds before the same alert repeats<input type="number" min="0" step="1" required value={cooldown} onChange={event => setCooldown(event.target.value)} /></label>}
          {service === 'discord' && <label>Webhook address<input type="password" value={webhook} onChange={event => setWebhook(event.target.value)} required={!saved.hasWebhook} autoComplete="off" placeholder={saved.hasWebhook ? 'Saved. Leave empty to keep it' : 'https://discord.com/api/webhooks/…'} /></label>}
          {service === 'email' && <>
            <label>SMTP server<input value={email.host} onChange={set('host')} required placeholder="smtp.gmail.com" autoCapitalize="off" /></label>
            <label>Port<input type="number" min="1" max="65535" value={email.port} onChange={set('port')} required /></label>
            <label>SMTP user<input type="email" value={email.user} onChange={set('user')} required /></label>
            <label>Send to<input type="email" value={email.to} onChange={set('to')} required /></label>
          </>}
        </div>
        {service === 'discord' && <p className="quiet">In Discord, open Server settings, Integrations, Webhooks, create a webhook and copy its address.</p>}
        {service === 'email' && !saved.hasEmailPassword && <p><strong>No email password.</strong> KDM never stores it. Set <code>KDM_SMTP_PASSWORD</code> in your terminal and start <code>kdm web</code> again. Alerts are not sent until then.</p>}
        {service !== saved.service && saved.service !== 'none' && <p className="quiet">Saving forgets the {SERVICES[saved.service]} details.</p>}
        <div className="toolbar"><button type="submit" className="primary" disabled={busy}>Save alerts</button></div>
      </form>
    </section>
  );
}
