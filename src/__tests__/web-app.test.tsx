import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AnalysisOutput } from '../analysis/types';
import { readLines } from '../web/api';
import { chatReducer, scanReducer, type Chat, type Scan } from '../web/hooks';
import { containerTone, linkTo, listWorkloads, matchingLines, parseHeaders, parseRoute } from '../web/model';
import { toRequest, type AnalyzeForm } from '../web/pages/Analyze';
import { chatScope } from '../web/pages/Copilot';
import { toProvider } from '../web/pages/Providers';
import { Report, reportTitle } from '../web/pages/Report';

const output = (change: Partial<AnalysisOutput> = {}): AnalysisOutput => ({ status: 'OK', problems: 0, results: [], errors: [], ...change });
const render = (value: AnalysisOutput, tokens: string[] = []) => renderToStaticMarkup(<Report report={{ type: 'result', scanId: 's', output: value, tokens }} apply={() => {}} />);

describe('workloads', () => {
  it.each([
    ['running', 'Up 3 hours', 'healthy'], ['running', 'Up 3 hours (unhealthy)', 'failing'], ['running', 'Up 2 seconds (health: starting)', 'pending'],
    ['exited', 'Exited (0) 1 hour ago', 'stopped'], ['exited', 'Exited (1) 1 hour ago', 'failing'], ['restarting', 'Restarting (1)', 'pending'],
    ['created', 'Created', 'stopped'], ['paused', 'Up 1 hour (Paused)', 'pending'],
  ])('shows a container that is %s, "%s" as %s', (state, status, tone) => {
    expect(containerTone({ state, status })).toBe(tone);
  });

  it('lists what needs attention first', () => {
    const pod = (name: string, status: string) => ({ name, namespace: 'shop', status, restarts: 0, node: 'n' });
    const list = listWorkloads({ pods: { items: [pod('a', 'Running'), pod('b', 'CrashLoopBackOff'), pod('c', 'Pending')] }, containers: { items: [] } });
    expect(list.map(item => item.name)).toEqual(['b', 'c', 'a']);
  });
});

it('reads back the links it creates', () => {
  const { page, query } = parseRoute(linkTo('logs', { kind: 'pod', name: 'a&b', namespace: undefined }));
  expect([page, query.get('name'), query.has('namespace')]).toEqual(['logs', 'a&b', false]);
  expect(parseRoute('#/unknown').page).toBe('overview');
});

it('searches logs without terminal colours', () => {
  expect(matchingLines('\x1b[31mERROR\x1b[0m one\nok two\n', 'error')).toEqual(['ERROR one']);
  expect(matchingLines('a\nb\n', ' ')).toEqual(['a', 'b']);
});

it('joins lines that arrive in several chunks', async () => {
  const chunks = async function* () { yield '{"a"'; yield ':1}\n{"b":2}\n{"c"'; yield ':3}'; };
  expect(await Array.fromAsync(readLines(chunks()))).toEqual(['{"a":1}', '{"b":2}', '{"c":3}']);
});

describe('scan', () => {
  const form: AnalyzeForm = { target: '', namespace: '', selector: '', checks: '', explain: '', anonymize: true, fresh: false };
  it.each([
    ['nothing', {}, { namespace: '', explain: false, multiAgent: false }],
    ['a profile', { checks: 'profile:core' }, { namespace: '', profile: 'core', explain: false, multiAgent: false }],
    ['a resource instead of the checks', { target: ' Pod/a ', checks: 'filter:Node' }, { namespace: '', targetResource: 'Pod/a', explain: false, multiAgent: false }],
    ['a provider', { explain: 'openai' }, { namespace: '', explain: true, multiAgent: false, backend: 'openai', anonymize: true, noCache: false }],
    ['the council', { explain: 'council' }, { namespace: '', explain: true, multiAgent: true, anonymize: true, noCache: false }],
  ])('requests %s', (_, change, expected) => {
    expect(toRequest({ ...form, ...change })).toEqual(expected);
  });

  it('fails when the connection closes without a report, and keeps a finished report', () => {
    const running: Scan = { status: 'running', message: '' };
    expect(scanReducer(running, { type: 'closed' }).status).toBe('failed');
    const done = scanReducer(running, { type: 'result', scanId: 's', output: output(), tokens: [] });
    expect(scanReducer(done, { type: 'closed' })).toBe(done);
  });
});

describe('report', () => {
  it('offers a fix only for findings on a live resource', () => {
    const row = { kind: 'Pod', name: 'a', errors: [{ text: 'one', findingId: 'f1' }, { text: 'two' }] };
    const scope = { runtime: 'kubernetes' as const, clusterId: 'c', context: 'prod' };
    expect(render(output({ results: [row], scope })).match(/>Fix</g)).toHaveLength(1);
    expect(render(output({ results: [row] }))).not.toContain('>Fix<');
  });

  it('does not report an incomplete scan as healthy', () => {
    const coverage = { status: 'partial' as const, checks: [], limitations: [] };
    expect(reportTitle(output({ coverage }))).toBe('Scan incomplete, 0 findings');
    expect(reportTitle(output())).toBe('No problems detected');
  });

  it('escapes cluster and AI text, and names the scanned context in commands', () => {
    const html = render(output({
      status: 'ProblemDetected', problems: 1, scope: { runtime: 'kubernetes', clusterId: 'c', context: 'prod' },
      results: [{ kind: 'Pod', name: 'api', namespace: 'shop', details: '**Cause** <script>x</script>', errors: [{ text: '<img src=x>', severity: 'error' }] }],
    }), ['Tokens 5 total']);
    expect(html).not.toMatch(/<script|<img/);
    expect(html).toContain('<strong>Cause</strong>');
    expect(html).toContain('kubectl --context=prod -n shop describe pod/api');
    expect(html).toContain('Tokens 5 total');
  });
});

describe('copilot', () => {
  it.each([
    ['', {}], ['scan=s1', { scanId: 's1' }], ['kind=container&name=db', { target: { kind: 'container', name: 'db' } }],
    ['kind=pod&name=api&namespace=shop', { target: { kind: 'pod', name: 'api', namespace: 'shop' } }],
  ])('limits a chat opened with "%s"', (query, scope) => {
    expect(chatScope(new URLSearchParams(query))).toEqual(scope);
  });

  it('collects answers and failures', () => {
    const start: Chat = { subject: '', entries: [], working: 'Starting' };
    const chat = [{ type: 'chat' as const, chatId: 'c1' }, { type: 'answer' as const, text: 'a' }, { type: 'error' as const, message: 'b' }].reduce(chatReducer, start);
    expect(chat).toMatchObject({ id: 'c1', working: undefined, entries: [{ from: 'copilot', text: 'a' }, { from: 'failure', text: 'b' }] });
  });
});

describe('provider form', () => {
  const form = { model: 'm', key: '', baseUrl: '', headers: '', temperature: '0', topP: '', topK: ' ', maxTokens: '10' };
  it('treats empty numbers as the default and leaves out empty secrets', () => {
    expect(toProvider('openai', form)).toEqual({ name: 'openai', model: 'm', baseUrl: '', temperature: 0, topP: null, topK: null, maxTokens: 10 });
  });

  it('reads headers with "=" in their value, and reports broken lines', () => {
    expect(parseHeaders('A=b=c\n\n B = d ')).toEqual({ A: 'b=c', B: 'd' });
    expect(() => parseHeaders('broken')).toThrow('Name=value');
  });
});
