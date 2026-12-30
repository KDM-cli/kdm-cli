import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analysisRequest } from '../server/web-data';
import { registry } from '../analyzers';
import {
  addCustomCheck, clearSettings, purgeCache, readCache, readCacheEntry, readSettings, removeCacheEntry, removeCustomCheck, removeProvider,
  saveNotifications, saveProvider, setChecks, setCouncil, setDefaultProvider,
} from '../server/web-settings';

const store = vi.hoisted(() => ({ data: {} as Record<string, any>, cache: new Map<string, string>() }));
vi.mock('conf', () => ({
  default: class {
    get store() { return structuredClone(store.data); }
    get(key: string) { return store.data[key]; }
    set(key: string, value: unknown) { store.data[key] = JSON.parse(JSON.stringify(value)); }
    delete(key: string) { delete store.data[key]; }
    clear() { store.data = {}; }
  },
}));
vi.mock('../cache', () => ({
  createCacheProvider: () => ({
    list: async () => [...store.cache.keys()].map(key => ({ key, createdAt: key })), load: async (key: string) => store.cache.get(key) ?? null,
    remove: async (key: string) => { store.cache.delete(key); }, purge: async () => { store.cache.clear(); },
  }),
}));

const provider = { name: 'openai', model: 'm', baseUrl: '', temperature: null, topP: null, topK: null, maxTokens: null };

beforeEach(() => { store.data = {}; store.cache.clear(); });
afterEach(() => vi.unstubAllEnvs());

describe('providers', () => {
  it.each([[true, ''], [false, '1'], [false, 'true']] as const)(
    'allows council explanations with a noop default (configured %s, environment %s)', (configured, env) => {
      store.data = { ai: { defaultProvider: 'noop', providers: [] }, multi_agent: configured };
      vi.stubEnv('KDM_MULTI_AGENT', env);
      expect(analysisRequest({ explain: true })).toMatchObject({ explain: true });
      expect(() => analysisRequest({ explain: true, multiAgent: false })).toThrow('Choose an AI provider');
      expect(() => analysisRequest({ explain: true, backend: 'noop' })).toThrow('Choose an AI provider');
    },
  );

  it('saves a provider and never returns its key or header values', () => {
    const settings = saveProvider({ ...provider, key: 'secret-key', headers: { 'X-Team': 'secret-header' }, maxTokens: 50 });
    expect(settings).toMatchObject({ defaultProvider: 'openai', providers: [{ name: 'openai', hasKey: true, headers: ['X-Team'], maxTokens: 50 }] });
    expect(JSON.stringify(settings)).not.toContain('secret');
    expect(store.data.ai.providers[0]).toMatchObject({ password: 'secret-key', customHeaders: { 'X-Team': 'secret-header' } });
  });

  it('keeps the key and headers when they are left empty, and clears other fields', () => {
    saveProvider({ ...provider, key: 'secret-key', headers: { a: 'b' }, baseUrl: 'http://x', temperature: 0.1 });
    saveProvider({ ...provider, model: 'n', key: '' });
    expect(store.data.ai.providers).toEqual([{ name: 'openai', model: 'n', password: 'secret-key', customHeaders: { a: 'b' } }]);
  });

  it('moves the default when the default provider is removed', () => {
    saveProvider(provider);
    saveProvider({ ...provider, name: 'groq' });
    expect(setDefaultProvider({ name: 'groq' }).defaultProvider).toBe('groq');
    expect(removeProvider({ name: 'groq' }).defaultProvider).toBe('openai');
    expect(removeProvider({ name: 'openai' }).defaultProvider).toBeUndefined();
    expect(() => removeProvider({ name: 'openai' })).toThrow('not configured');
  });

  it.each([
    { name: 'unknown' }, { temperature: 3 }, { topP: 0 }, { topK: 1.5 }, { headers: { 'a b': 'c' } }, { headers: { a: 'b\r\nc: d' } }, { password: 'x' },
  ])('rejects %j', change => {
    expect(() => saveProvider({ ...provider, ...change })).toThrow();
    expect(store.data).toEqual({});
  });
});

describe('checks', () => {
  it('shows the defaults until checks are chosen, and refuses none or unknown ones', () => {
    expect(readSettings().activeChecks).toEqual(registry.defaults());
    expect(setChecks({ names: ['Pod', 'Pod'] }).activeChecks).toEqual(['Pod']);
    expect(() => setChecks({ names: [] })).toThrow('Keep at least one');
    expect(() => setChecks({ names: ['Nope'] })).toThrow('Unknown check');
  });

  it('adds a custom check to scans, and removes it from the chosen checks too', () => {
    expect(addCustomCheck({ name: 'disk', command: 'df' }).checks).toContainEqual({ name: 'disk', custom: true });
    setChecks({ names: ['Pod', 'disk'] });
    const settings = removeCustomCheck({ name: 'disk' });
    expect(settings.activeChecks).toEqual(['Pod']);
    expect(settings.checks.some(({ name }) => name === 'disk')).toBe(false);
  });

  it.each([
    { name: 'Pod', command: 'x' }, { name: 'a' }, { name: 'a', command: 'x', url: 'http://x' }, { name: 'a', url: 'file:///etc/passwd' }, { name: '-a', command: 'x' },
  ])('rejects the custom check %j', input => {
    expect(() => addCustomCheck(input)).toThrow();
    expect(store.data.customAnalyzers).toBeUndefined();
  });
});

describe('alerts', () => {
  const webhook = 'https://discord.com/api/webhooks/123/token-abc';
  it('keeps a saved webhook without returning it', () => {
    const settings = saveNotifications({ service: 'discord', cooldown: 60, webhook });
    expect(settings.notifications).toMatchObject({ service: 'discord', hasWebhook: true, cooldown: 60 });
    expect(JSON.stringify(settings)).not.toContain('token-abc');
    saveNotifications({ service: 'discord', cooldown: 90 });
    expect(store.data).toMatchObject({ discord_webhook: webhook, alert_cooldown: 90 });
  });

  it('forgets the previous service', () => {
    saveNotifications({ service: 'discord', cooldown: 60, webhook });
    vi.stubEnv('KDM_SMTP_PASSWORD', 'smtp-secret');
    const settings = saveNotifications({ service: 'email', cooldown: 60, host: 'smtp.example.com', port: 587, user: 'a@example.com', to: 'b@example.com' });
    expect(settings.notifications).toMatchObject({ service: 'email', hasWebhook: false, hasEmailPassword: true, host: 'smtp.example.com' });
    expect(JSON.stringify([settings, store.data])).not.toContain('smtp-secret');
    expect(saveNotifications({ service: 'none', cooldown: 60 }).notifications.host).toBeUndefined();
  });

  it.each([
    { service: 'discord', cooldown: 1 }, { service: 'discord', cooldown: 1, webhook: 'https://evil.example/hook' },
    { service: 'email', cooldown: 1, host: 'h', port: 70000, user: 'a@example.com', to: 'b@example.com' }, { service: 'none', cooldown: -1 },
  ])('rejects %j', input => {
    expect(() => saveNotifications(input)).toThrow();
    expect(store.data).toEqual({});
  });
});

it('turns the council on and off', () => {
  expect(setCouncil({ enabled: true }).multiAgent).toBe(true);
  expect(setCouncil({ enabled: false }).multiAgent).toBe(false);
});

it('forgets every setting on reset, also for this process', () => {
  saveProvider({ ...provider, key: 'k' });
  addCustomCheck({ name: 'disk', command: 'df' });
  clearSettings({});
  expect(store.data).toEqual({});
  expect(registry.has('disk')).toBe(false);
});

it('lists, reads and removes saved explanations', async () => {
  store.cache.set('a1', JSON.stringify({ version: 1, text: 'Use more memory' })).set('b2', 'old format');
  expect((await readCache()).entries.map(({ key }) => key)).toEqual(['b2', 'a1']);
  expect(await readCacheEntry(new URLSearchParams({ key: 'a1' }))).toEqual({ text: 'Use more memory' });
  expect((await removeCacheEntry({ key: 'a1' })).entries).toHaveLength(1);
  await expect(readCacheEntry(new URLSearchParams({ key: 'a1' }))).rejects.toMatchObject({ status: 404 });
  await expect(removeCacheEntry({ key: '../b2' })).rejects.toThrow();
  expect((await purgeCache()).entries).toEqual([]);
});
