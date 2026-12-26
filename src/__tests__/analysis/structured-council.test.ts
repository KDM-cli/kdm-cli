import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { runAgentCouncilProcess } from '../../agent/python-bridge';
import { councilIncident } from '../../agent/council-incident';
import { resourceFacts } from '../../analysis/evidence';
import type { AnalysisOutput } from '../../analysis/types';

function options(reason: string) {
  const row = { kind: 'Pod', namespace: 'demo', name: 'worker', errors: [{ text: 'Worker terminated: ' + reason, evidenceIds: ['obs-1'] }] };
  const value = resourceFacts({ status: { containerStatuses: [{ name: 'app', ready: false, restartCount: 1,
    lastState: { terminated: { reason, exitCode: 137 } } }] } } as never);
  const output: Partial<AnalysisOutput> = { analysisId: 'session', evidence: [{ id: 'obs-1', value,
    subject: { runtime: 'kubernetes', clusterId: 'fixture', kind: 'Pod', name: 'worker', namespace: 'demo', apiVersion: 'v1', apiGroup: '' },
    source: { collector: 'list', fieldPath: 'items' }, outcome: 'available', redaction: 'sanitized',
    startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:00:00Z' }],
    coverage: { status: 'complete', checks: [], limitations: [] } };
  return { incident: councilIncident(output as AnalysisOutput, row, true, ['worker', 'demo']), context: {}, failureText: '', timeoutMs: 4000 };
}

const noPackages = ((cmd: string, args: string[], opts: object) => spawn(cmd, ['-I', '-S', ...args], opts)) as typeof spawn;

it('reads the scoped observation over stdin and diagnoses an OOM with Python site packages disabled', async () => {
  const request = options('OOMKilled');
  expect(JSON.stringify(request.incident.observations)).not.toMatch(/"worker"|"app"|"demo"/);
  const result = await runAgentCouncilProcess({ ...request, spawnFn: noPackages });
  expect(result.rootCause).toContain('OOMKilled');
  expect(result.evidenceCitations).toEqual(['obs-1']);
  expect(result.bestSolution.commandToRun).toBeUndefined();
});

it('reports an unavailable model for an ambiguous SIGKILL', async () => {
  await expect(runAgentCouncilProcess({ ...options('Error'), spawnFn: noPackages })).rejects.toThrow('Python runner needs the ollama package');
});

it.each([
  ['offline', 'Cannot reach Ollama'],
  ['no_reports', 'No specialist returned'],
  ['no_conclusion', 'could not verify a cause'],
  ['unknown', 'Council investigation unavailable'],
])('displays a safe reason for %s without passing through Python errors', async (code, reason) => {
  const script = `import json,sys
h=json.loads(sys.stdin.readline())
print(json.dumps(dict(type='error', sessionId=h['sessionId'], incidentId=h['incidentId'],
    code=sys.argv[1], message='PRIVATE')), flush=True)`;
  const spawnFn = (() => spawn('python3', ['-c', script, code])) as typeof spawn;
  const message = await runAgentCouncilProcess({ ...options('Error'), spawnFn }).then(() => '', error => error.message);
  expect(message).toContain(reason);
  expect(message).not.toContain('PRIVATE');
});

it.each(['unknown-id', 'stale-session', 'malformed', 'oversized', 'early-eof'])('closes a child on %s', async fault => {
  let child!: ChildProcess;
  const script = `import sys,json
h=json.loads(sys.stdin.readline())
m=dict(type='tool_request',tool='read_evidence',sessionId=h['sessionId'],incidentId=h['incidentId'],callId='1',ids=h['evidenceIds'])
fault=sys.argv[1]
if fault=='early-eof':sys.exit(0)
if fault=='unknown-id':m['ids']=['unrelated']
if fault=='stale-session':m['sessionId']='stale'
print('x'*(2**21+1) if fault=='oversized' else '{' if fault=='malformed' else json.dumps(m),flush=True)
sys.stdin.readline()`;
  const spawnFn = (() => child = spawn('python3', ['-u', '-c', script, fault])) as typeof spawn;
  const promise = runAgentCouncilProcess({ ...options('Error'), spawnFn });
  const closed = once(child, 'close');
  await expect(promise).rejects.toThrow();
  await closed;
});

it('cancels an active subprocess through the request signal', async () => {
  const controller = new AbortController();
  let child!: ChildProcess;
  const spawnFn = (() => child = spawn('python3', ['-c', 'import time;time.sleep(30)'])) as typeof spawn;
  const promise = runAgentCouncilProcess({ ...options('Error'), spawnFn, signal: controller.signal });
  const closed = once(child, 'close');
  controller.abort();
  await expect(promise).rejects.toThrow(/cancelled/);
  await closed;
});

it('does not ask the model for a diagnosis without any retained observations', async () => {
  const request = options('Error');
  request.incident.observations = [];
  request.incident.header.evidenceIds = [];
  request.incident.header.findings[0].evidenceIds = [];
  await expect(runAgentCouncilProcess({ ...request, spawnFn: noPackages })).rejects.toThrow('No specialist returned');
});

it.each([
  ['brokered', ''],
  ['direct', ''],
  ['fabricated', 'No specialist returned'],
  ['mixed', 'No specialist returned'],
  ['uncited', 'No specialist returned'],
  ['invalid-lead', 'could not verify a cause'],
  ['invalid-contradiction', 'could not verify a cause'],
])('validates %s model citations through the Python council', async (mode, error) => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = mkdtempSync(join(tmpdir(), 'kdm-council-model-'));
  try {
    writeFileSync(join(directory, 'ollama.py'), `import json
class Client:
    def __init__(self, **kwargs): pass
    def list(self): return {"models": []}
    def chat(self, think=None, **kwargs):
        assert think is False
        schema = kwargs["format"]
        mode = "${mode}"
        prompt = kwargs["messages"][-1]["content"]
        if "TOOL EXECUTION HISTORY" in prompt:
            assert "obs-1" in prompt
            assert schema["oneOf"][0]["properties"]["evidence"]["items"]["enum"] == ["obs-1"]
            assert schema["oneOf"][1]["properties"]["args"]["properties"]["ids"]["items"]["enum"] == ["obs-1"]
            ids = {"fabricated":["finding-1"],"mixed":["obs-1","invented"],"uncited":[]}.get(mode, ["obs-1"])
            result = {"summary":"Observed termination","evidence":ids,"confidence":"low"}
            if mode == "brokered":
                if "No previous tool executions" in prompt:
                    result = {"action":"call","tool":"read_evidence","args":{"ids":["obs-1"]}}
                else:
                    result = {"action":"final_answer","report":result}
        else:
            fields = schema["properties"]["hypotheses"]["items"]["properties"]
            assert fields["supporting_evidence"]["items"]["enum"] == ["obs-1"]
            assert fields["contradicting_evidence"]["items"]["enum"] == ["obs-1"]
            ids = ["obs-1","obs-2"] if mode == "invalid-lead" else ["obs-1"]
            contra = ["obs-99"] if mode == "invalid-contradiction" else []
            result = {"hypotheses":[{"description":"External termination","likelihood":0.6,
                                     "supporting_evidence":ids,"contradicting_evidence":contra}]}
        return {"message":{"content":json.dumps(result)}}
`);
    const spawnFn = ((cmd: string, args: string[], opts: object) =>
      spawn(cmd, ['-S', ...args], { ...opts, env: { ...process.env, PYTHONPATH: directory } })) as typeof spawn;
    const events: string[] = [];
    const request = options('Error');
    const id = 'a'.repeat(64);
    request.incident.observations[0].id = id;
    request.incident.header.evidenceIds = [id];
    request.incident.header.findings[0].evidenceIds = [id];
    const running = runAgentCouncilProcess({ ...request, spawnFn,
      onEvent: event => { if ('role' in event) events.push(event.role + '/' + event.event); },
    });
    if (error) {
      await expect(running).rejects.toThrow(error);
      return;
    }
    const result = await running;
    for (const role of ['runtime', 'config', 'resource']) {
      expect(events.filter(e => e.startsWith(role + '/'))).toEqual([
        role + '/agent_start', ...(mode === 'brokered' ? [role + '/agent_progress'] : []), role + '/agent_complete',
      ]);
    }
    expect(events.slice(-2)).toEqual(['synthesizer/agent_start', 'synthesizer/agent_complete']);
    expect(result.rootCause).toBe('Hypothesis: External termination');
    expect(result.findings.map(f => f.role)).toEqual(['runtime', 'config', 'resource']);
    expect(result.evidenceCitations).toEqual([id]);
    expect(result.findings.every(f => f.evidence?.[0] === id)).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('reassembles split frames and waits for a successful child exit', async () => {
  const script = `import sys,json,time
h=json.loads(sys.stdin.readline())
m=dict(type='tool_request',sessionId=h['sessionId'],incidentId=h['incidentId'],tool='read_evidence',ids=['obs-1'],callId='a')
line=json.dumps(m)
sys.stdout.write(line[:12]);sys.stdout.flush();time.sleep(.03);print(line[12:],flush=True)
reply=json.loads(sys.stdin.readline())
assert reply['observations'][0]['id']=='obs-1'
print(json.dumps(dict(type='complete',sessionId=h['sessionId'],incidentId=h['incidentId'],consensus={
'rootCause':'observed','confidence':'low','findings':[],'evidenceCitations':['obs-1'],
'bestSolution':{'actionTitle':'Review','steps':[],'riskLevel':'low'}})),flush=True)
sys.exit(int(sys.argv[1]))`;
  for (const code of [0, 1]) {
    const spawnFn = (() => spawn('python3', ['-c', script, String(code)])) as typeof spawn;
    const promise = runAgentCouncilProcess({ ...options('Error'), spawnFn });
    if (code) await expect(promise).rejects.toThrow();
    else expect((await promise).rootCause).toBe('observed');
  }
});

it('retains a bounded stderr tail on early exit', async () => {
  const spawnFn = (() => spawn('python3', ['-c', 'import sys;sys.stdin.readline();sys.stderr.write("x"*100000+"tail")'])) as typeof spawn;
  const message = await runAgentCouncilProcess({ ...options('Error'), spawnFn }).then(() => '', error => error.message);
  expect(message.endsWith('tail')).toBe(true);
  expect(Buffer.byteLength(message)).toBeLessThanOrEqual(16384);
});

it('keeps an unrelated finding open even when the same Pod has an OOM observation', async () => {
  const request = options('OOMKilled');
  request.incident.header.findings.push({
    ...request.incident.header.findings[0], text: 'Dependency unavailable',
  });
  await expect(runAgentCouncilProcess({ ...request, spawnFn: noPackages })).rejects.toThrow();
});

it('rejects a stale tool response in the actual Python entry point', async () => {
  const { getCouncilScriptPath } = await import('../../agent/python-bridge');
  const { createInterface } = await import('node:readline');
  const child = spawn('python3', ['-I', '-S', '-u', getCouncilScriptPath(), '--structured']);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const closed = once(child, 'close');
  try {
    const { header } = options('OOMKilled').incident;
    child.stdin.write(JSON.stringify({ ...header, type: 'start', budgets: { maxCalls: 8, maxTurns: 2, timeoutMs: 1000 } }) + '\n');
    const request = JSON.parse((await lines.next()).value);
    expect(request.type).toBe('tool_request');
    child.stdin.end(JSON.stringify({ ...request, type: 'tool_result', callId: 'stale', observations: [] }) + '\n');
    expect(JSON.parse((await lines.next()).value)).toMatchObject({ type: 'error', incidentId: header.incidentId });
    expect((await lines.next()).done).toBe(true);
  } finally {
    child.kill();
    await closed;
  }
});
