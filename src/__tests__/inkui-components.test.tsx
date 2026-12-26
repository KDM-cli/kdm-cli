import { PassThrough } from 'node:stream';
import { render } from 'ink';
import { useState, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as store from '../config/store';
import * as containers from '../docker/containers';
import * as pods from '../kubernetes/pods';
import { AuthDashboard } from '../ui/AuthDashboard';
import { Autocomplete } from '../ui/components/Autocomplete';
import { Confirm } from '../ui/components/Confirm';
import { LogView } from '../ui/components/LogView';
import { Sparkline } from '../ui/components/Sparkline';
import { StatusIndicator } from '../ui/components/StatusIndicator';
import { addSample, clusterCpu } from '../ui/usage-history';
import { WatchDashboard } from '../ui/WatchDashboard';

const ESC = '\u001b';
const DOWN = '\u001b[B';
const apps: { unmount: () => void }[] = [];
afterEach(() => {
  apps.splice(0).forEach(app => app.unmount());
  vi.restoreAllMocks();
});

function mount(element: ReactElement) {
  let frame = '';
  const stdout = Object.assign(new PassThrough(), { columns: 100, rows: 30, isTTY: true });
  stdout.on('data', data => {
    const text = data.toString().replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, '');
    if (text.trim()) frame = text;
  });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {}, ref: () => {}, unref: () => {} });
  const app = render(element, { stdout: stdout as never, stdin: stdin as never, debug: true, patchConsole: false });
  apps.push(app);
  return {
    screen: () => frame,
    shows: (text: string) => vi.waitFor(() => expect(frame).toContain(text)),
    press: async (...keys: string[]) => {
      for (const key of keys) {
        await app.waitUntilRenderFlush();
        stdin.write(key);
        // Ink waits briefly after Esc in case it starts a longer key code.
        await new Promise(resolve => setTimeout(resolve, 40));
      }
    },
  };
}

describe('Confirm', () => {
  it.each([['y', 'yes'], ['Y', 'yes'], ['n', 'no'], [ESC, 'no'], ['\r', 'no']])('answers %j with %s', async (key, answer) => {
    const answers: string[] = [];
    const { press, shows } = mount(<Confirm message="Delete it?" onConfirm={() => answers.push('yes')} onCancel={() => answers.push('no')} />);
    await shows('Delete it? (y/N)');
    await press('x', key);
    await vi.waitFor(() => expect(answers).toEqual([answer]));
  });

  it('answers once', async () => {
    const onConfirm = vi.fn();
    const { press } = mount(<Confirm message="Delete it?" onConfirm={onConfirm} onCancel={() => {}} />);
    await press('y', 'y');
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('leaves the Watch screen open when Esc declines', async () => {
    vi.spyOn(pods, 'getRunningPods').mockResolvedValue([{ name: 'web', namespace: 'demo', status: 'Running', restarts: 0 } as never]);
    vi.spyOn(pods, 'getK8sClusterStats').mockResolvedValue({ cpu: '1m', memory: '1MiB', source: 'metrics-server' } as never);
    vi.spyOn(containers, 'getRunningContainers').mockResolvedValue([]);
    vi.spyOn(containers, 'getDockerSystemStats').mockResolvedValue(null as never);
    const onBack = vi.fn();
    const { press, shows } = mount(<WatchDashboard onBack={onBack} />);
    await shows('● RUNNING');
    await press('r');
    await shows('Delete Pod demo/web?');
    await press(ESC);
    await shows('Kubernetes Pods (1)');
    expect(onBack).not.toHaveBeenCalled();
    await press(ESC);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('removes a provider only after y and keeps the result on screen', async () => {
    vi.spyOn(store, 'getAIConfig').mockReturnValue({ providers: [{ name: 'openai', model: 'm' }], defaultProvider: 'openai' } as never);
    const save = vi.spyOn(store, 'setAIConfig').mockImplementation(() => {});
    const onBack = vi.fn();
    const { press, shows } = mount(<AuthDashboard onBack={onBack} />);
    await shows('Default');
    await press('r');
    await shows('(y/N)');
    await press(ESC);
    await shows('Set default');
    expect(save).not.toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();
    await press('r', 'y');
    await shows('Successfully removed');
    expect(save).toHaveBeenCalledWith({ providers: [], defaultProvider: undefined });
  });
});

describe('Autocomplete', () => {
  const items = Array.from({ length: 12 }, (_, i) => ({ value: `id-${i}`, label: `web-${i}`, description: 'demo' }));
  function Picker({ onSelect, initialValue }: { onSelect: (value: string) => void; initialValue?: string }) {
    const [query, setQuery] = useState('');
    return <Autocomplete items={items} query={query} onQueryChange={setQuery} onSelect={item => onSelect(item.value)} initialValue={initialValue} maxVisible={4} />;
  }

  it('filters pasted text and selects a match', async () => {
    const onSelect = vi.fn();
    const { press, shows, screen } = mount(<Picker onSelect={onSelect} />);
    await press('web-1');
    await shows('> web-1 ');
    expect(screen()).not.toContain('web-2');
    await press(DOWN, '\r');
    expect(onSelect).toHaveBeenCalledWith('id-10');
  });

  it('scrolls to items below the visible rows and stops at the end', async () => {
    const onSelect = vi.fn();
    const { press, shows } = mount(<Picker onSelect={onSelect} initialValue="id-10" />);
    await shows('> web-10');
    await press(DOWN, DOWN, DOWN);
    await shows('> web-11');
    await press('\r');
    expect(onSelect).toHaveBeenCalledWith('id-11');
  });

  it('does nothing on Enter when nothing matches', async () => {
    const onSelect = vi.fn();
    const { press, shows } = mount(<Picker onSelect={onSelect} />);
    await press('zzz');
    await shows('No matches');
    await press('\r');
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('Sparkline', () => {
  it('scales from zero and draws only real samples', async () => {
    await mount(<Sparkline data={[0, 50, 100]} />).shows('▁▅█');
    await mount(<Sparkline data={[99, 100]} />).shows('██');
    expect(mount(<Sparkline data={[42]} />).screen()).toBe('');
  });

  it('starts over after a missing reading and ignores fixed requests', () => {
    expect(addSample([1, 2], 3)).toEqual([1, 2, 3]);
    expect(addSample([1, 2], undefined)).toEqual([]);
    expect(addSample(Array(20).fill(1), 2)).toHaveLength(20);
    expect(clusterCpu({ cpu: '250m', source: 'metrics-server' })).toBe(250);
    expect(clusterCpu({ cpu: '250m', source: 'requests' })).toBeUndefined();
  });
});

it('tells failing and healthy apart without color', async () => {
  await mount(<StatusIndicator status="online" label="RUNNING" />).shows('● RUNNING');
  await mount(<StatusIndicator status="error" label="FAILED" />).shows('✕ FAILED');
});

it('follows new log lines, and pauses while scrolled back', async () => {
  const entries = Array.from({ length: 20 }, (_, id) => ({ id, message: `GET /${id}` }));
  const { press, shows } = mount(<LogView entries={entries} height={5} />);
  await shows('Following · 16–20 / 20');
  await press('g');
  await shows('Paused · 1–5 / 20');
  await press('G');
  await shows('GET /19');
});
