import { afterEach, expect, it, vi } from 'vitest';
import { registerSavedAnalyzers } from '../commands/custom-analyzer';
import { registry } from '../analyzers';
import { getConfig } from '../config/store';

vi.mock('../config/store', async importOriginal => ({ ...await importOriginal<object>(), getConfig: vi.fn(() => ({})) }));
afterEach(() => { registry.unregister('license-check'); });

it('makes saved custom analyzers available without replacing built-ins', () => {
  const pod = registry.get('Pod');
  vi.mocked(getConfig).mockReturnValue({ customAnalyzers: [
    { name: 'license-check', command: 'true' }, { name: 'Pod', command: 'true' }, null as never,
  ] });
  registerSavedAnalyzers();
  expect(registry.has('license-check')).toBe(true);
  expect(registry.get('Pod')).toBe(pod);
});

it('tolerates unreadable configuration', () => {
  vi.mocked(getConfig).mockImplementation(() => { throw new Error('bad config'); });
  expect(registerSavedAnalyzers).not.toThrow();
});
