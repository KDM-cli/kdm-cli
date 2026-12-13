import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoreV1Event } from '@kubernetes/client-node';
import { eventTime, latestEvent, matchesEvent } from '../../kubernetes/events';
import { ancestors } from '../../analysis/resource-graph';
import { registry } from '../../analyzers';
import { createCustomAnalyzer } from '../../analyzers/custom';
import { scan } from '../../analysis/scan';

vi.mock('../../config/store', () => ({ getConfig: () => ({}) }));

afterEach(() => {
  for (const name of ['External', 'First', 'Second']) registry.unregister(name);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('event identity and ordering', () => {
  const metadata = { name: 'app', uid: 'new', namespace: 'one' };
  const event = { metadata, involvedObject: { ...metadata, kind: 'Pod' }, firstTimestamp: new Date(1),
    eventTime: new Date(2), lastTimestamp: new Date(3), series: { count: 1, lastObservedTime: new Date(4) } } as CoreV1Event;

  it('uses series, last, event and first timestamps in that order', () => {
    expect(eventTime(event)).toBe(4);
    expect(eventTime({ ...event, series: undefined })).toBe(3);
    expect(eventTime({ ...event, series: undefined, lastTimestamp: undefined })).toBe(2);
    expect(eventTime({ ...event, series: undefined, lastTimestamp: undefined, eventTime: undefined })).toBe(1);
  });

  it('breaks ties consistently and rejects missing, replaced and cross-namespace identities', () => {
    const other = { ...event, metadata: { ...metadata, name: 'another' } };
    expect(latestEvent([event, other], 'Pod', { metadata })).toBe(latestEvent([other, event], 'Pod', { metadata }));
    for (const change of [{ uid: undefined }, { uid: 'old' }, { namespace: 'two' }, { name: 'other' }]) {
      expect(matchesEvent(event, 'Pod', { metadata: { ...metadata, ...change } })).toBe(false);
    }
  });

  it('bounds owner cycles, depth and missing identities', async () => {
    const node = (name: string, parent: string) => ({ metadata: { name, uid: name, namespace: 'one',
      ownerReferences: [{ kind: 'Pod', apiVersion: 'v1', name: parent, uid: parent }] } });
    const a = node('a', 'b');
    const b = node('b', 'a');
    vi.spyOn(registry, 'describe').mockReturnValue({ name: 'Pod', aliases: [], profiles: [], dependencies: [],
      subject: { kind: 'Pod', apiVersion: 'v1', scope: 'namespaced' }, readTarget: async () => [a, b] });
    await expect(ancestors({ kind: 'Pod', object: a }, {})).rejects.toThrow('cycle');
    await expect(ancestors({ kind: 'Pod', object: a }, {}, 0)).rejects.toThrow('depth');
    await expect(ancestors({ kind: 'Pod', object: node('x', '') }, {})).rejects.toThrow('Missing');
  });
});

describe('analyzer boundary', () => {
  const row = { kind: 'Pod', name: 'demo', errors: [{ text: 'bad' }, { text: 'bad' }] };
  it('keeps valid siblings and rejects malformed data without mutating shared rows', async () => {
    registry.register({ name: 'External', analyze: async () => [row, { errors: 'bad' } as never] });
    const { output } = await scan({ filters: ['External'] });
    expect(output.coverage?.status).toBe('partial');
    expect(output.coverage?.checks[0].outcome).toBe('failed');
    expect(output.problems).toBe(1);
    expect(row.errors).toHaveLength(2);
    expect(output.findings![0].evidenceIds).toEqual([output.evidence![0].id]);
  });

  it('orders and deduplicates independently of completion and input order', async () => {
    let reverse = false;
    for (const name of ['First', 'Second']) registry.register({ name, async analyze() {
      if ((name === 'First') === reverse) await new Promise(resolve => setTimeout(resolve, 10));
      const rows = [row, { ...row, name: 'another' }, row];
      return reverse ? rows.reverse() : rows;
    } });
    const options = { filters: ['First', 'Second'] };
    const first = await scan(options);
    reverse = true;
    const second = await scan(options);
    expect(first.output.results).toEqual(second.output.results);
    expect(first.output.findings).toEqual(second.output.findings);
    expect(first.output.problems).toBe(4);
  });

  it.each(['', 'invalid', '{"errors":[]}', '{"kind":"Pod","name":"x","errors":[{}]}', 'x'.repeat(1048577)])
    ('fails invalid or oversized HTTP payload %#', async body => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(body)));
      registry.register(createCustomAnalyzer({ name: 'External', url: 'https://example.invalid' }));
      const { output } = await scan({ filters: ['External'] });
      expect(output.coverage?.status).toBe('failed');
      expect(output.problems).toBe(0);
    });

  it('bounds script output and keeps command text out of errors', async () => {
    registry.register(createCustomAnalyzer({ name: 'External', command: 'node -e "console.log(\'PRIVATE\'.repeat(200000))"' }));
    const { output } = await scan({ filters: ['External'] });
    expect(output.coverage?.status).toBe('failed');
    expect(JSON.stringify(output)).not.toContain('PRIVATE');
  });
});
