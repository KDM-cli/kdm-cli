import { describe, expect, it } from 'vitest';
import { classifyCrash, likelyCause } from '../remediation/crash-cause';

/** Expected values come from the original model, before it was packed. */
const PARITY = { label: 'dependency_unreachable', confidence: 0.999331, lines: ['web-1  | INFO starting', 'web-1  | Error: getaddrinfo ENOTFOUND orders-db', 'web-1  | startup failed'] };
const nodeStack = Array.from({ length: 45 }, (_, i) => `${i}: 0x10${i}a node::Start(int, char**) [/usr/local/bin/node]`);

describe('likely crash cause', () => {
  it.each([
    ['dependency_unreachable', ['Error: connect ECONNREFUSED 10.0.0.5:5432', '    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1636:16)']],
    ['missing_env', ['Traceback (most recent call last):', '  File "/app/main.py", line 3, in <module>', "KeyError: 'DATABASE_URL'"]],
    ['port_in_use', ['time="2026-12-27T10:00:00Z" level=fatal msg="listen tcp :8080: bind: address already in use"']],
    ['permission_denied', ["mkdir: cannot create directory '/data/logs': Permission denied"]],
    ['missing_module', ["ModuleNotFoundError: No module named 'flask'"]],
    ['bad_command', ['exec /usr/local/bin/app: exec format error']],
    ['app_bug', ['  File "/app/main.py", line 1', '    print(1', "SyntaxError: '(' was never closed"]],
    ['out_of_memory', ['FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory', '----- Native stack trace -----', ...nodeStack]],
  ])('recognises %s', (label, lines) => {
    const cause = likelyCause(lines);
    expect(cause?.label).toBe(label);
    expect(cause!.confidence).toBeGreaterThanOrEqual(0.6);
    expect(cause!.confidence).toBeLessThanOrEqual(1);
  });

  it.each([
    ['a healthy log', ['INFO connected to redis', 'INFO listening on :8080']],
    ['a clean shutdown', ['Received SIGTERM', 'closing 4 connections', 'bye']],
    ['an error without a reason', ['exiting with code 1']],
    ['no log', []],
    ['only stack frames', nodeStack],
  ])('says nothing for %s', (_, lines) => {
    expect(likelyCause(lines)).toBeUndefined();
  });

  it('gives the same probability as the original model', () => {
    const { label, confidence } = classifyCrash(PARITY.lines);
    expect(label).toBe(PARITY.label);
    expect(confidence).toBeCloseTo(PARITY.confidence, 4);
  });
});
