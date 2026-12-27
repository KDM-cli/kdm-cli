import { PassThrough } from 'node:stream';
import { render } from 'ink';
import { afterEach, expect, it, vi } from 'vitest';
import * as fix from '../remediation/workload-fix';
import { ApplyFix } from '../ui/components/ApplyFix';

afterEach(() => vi.restoreAllMocks());

function open(columns = 80) {
  let frame = '';
  const stdout = Object.assign(new PassThrough(), { columns, rows: 30, isTTY: true });
  stdout.on('data', data => { frame = data.toString(); });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {}, ref: () => {}, unref: () => {} });
  const app = render(<ApplyFix output={{} as never} options={{}} cause={{ summary: 'Memory pressure', container: 'app', fault: 'memory' } as never}
    close={() => {}} finish={() => {}} />, { stdout: stdout as never, stdin: stdin as never, debug: true, patchConsole: false });
  // Ink can print a prompt before its input handler is ready.
  const press = async (key: string) => { await app.waitUntilRenderFlush(); stdin.write(key); };
  return { app, press, shows: (text: string) => vi.waitFor(() => expect(frame.replace(/\u001b\[[0-9;]*m/g, '')).toContain(text)) };
}

function mockFix() {
  vi.spyOn(fix, 'prepareFix').mockResolvedValue({ target: { kind: 'Deployment', name: 'checkout', namespace: 'demo' },
    session: { context: 'local' }, current: '64Mi', suggested: '128Mi', prompt: 'New limit' } as never);
  return vi.spyOn(fix, 'previewFix').mockResolvedValue({ input: '128Mi', old: '64Mi', value: '128Mi', field: 'limits/memory' });
}

it('follows a fix from the check to verification', async () => {
  mockFix();
  let report!: Parameters<typeof fix.applyAndVerify>[2];
  vi.spyOn(fix, 'applyAndVerify').mockImplementation((_draft, _input, progress) => {
    report = progress;
    return new Promise(() => {});
  });
  const { app, press, shows } = open();
  try {
    await shows('✓ Check  ──  ● Change  ──  ○ Review  ──  ○ Apply  ──  ○ Verify');
    await press('\r');
    await shows('Server dry run passed');
    await shows('✓ Change  ──  ● Review  ──  ○ Apply');
    await press('y');
    await shows('✓ Review  ──  ● Apply  ──  ○ Verify');
    report('Waiting for readiness', 'verify');
    await shows('✓ Apply  ──  ● Verify');
  } finally {
    app.unmount();
  }
});

it('marks the change as failed when Kubernetes rejects it, then recovers', async () => {
  mockFix().mockRejectedValueOnce(new Error('rejected'));
  const { app, press, shows } = open();
  try {
    await shows('● Change');
    await press('\r');
    await shows('✓ Check  ──  ✕ Change  ──  ○ Review');
    await press('\r');
    await shows('✓ Change  ──  ● Review');
  } finally {
    app.unmount();
  }
});

it('marks the check as failed when the workload cannot be read', async () => {
  vi.spyOn(fix, 'prepareFix').mockRejectedValue(new Error('gone'));
  const { app, shows } = open();
  try {
    await shows('✕ Check  ──  ○ Change');
  } finally {
    app.unmount();
  }
});

it('shows only the position in a narrow terminal', async () => {
  mockFix();
  const { app, shows } = open(40);
  try {
    await shows('Step 2 of 5 · Change');
  } finally {
    app.unmount();
  }
});

it('shows the likely cause above the log lines', async () => {
  mockFix();
  vi.mocked(fix.prepareFix).mockResolvedValue({ target: { kind: 'Pod', name: 'web', namespace: 'demo' }, session: { context: 'local' },
    current: '64Mi', suggested: '', prompt: 'New limit', logs: ['connect ECONNREFUSED'],
    likely: { label: 'x', confidence: 0.94, title: 'the app cannot reach another service', hint: 'Check the host.' } } as never);
  const { app, shows } = open(120);
  try {
    await shows('Likely cause the app cannot reach another service (94% sure, from the log). Check the host.');
    await shows('Last log lines before the crash');
  } finally {
    app.unmount();
  }
});
