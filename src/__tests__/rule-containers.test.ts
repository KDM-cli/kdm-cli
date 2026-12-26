import { describe, expect, it } from 'vitest';
import { RuleEngine } from '../rules';

const engine = new RuleEngine();
const evaluate = (...lines: string[]) => engine.evaluate({ failureText: lines.join('\n'), context: { name: 'web', namespace: 'demo' } })!;

describe('rule attribution', () => {
  it('blames the container on the matching line', () => {
    const crash = evaluate('Container healthy is not ready', 'Container bad is waiting in CrashLoopBackOff',
      'Container bad previous termination, exit 7 Error');
    expect(crash.commandToRun).toBe('kubectl logs web -c bad -n demo --previous');
    expect(crash.details).toContain('Exit code 7 detected');
  });

  it('does not let an earlier OOM kill hide the current failure', () => {
    const match = evaluate('Container app previous termination, exit 137 OOMKilled', 'Container app is waiting in ImagePullBackOff');
    expect(match.ruleId).toBe('rule.kubernetes.image_pull');
  });

  it('still reports the OOM kill behind a crash loop', () => {
    const match = evaluate('Container app is waiting in CrashLoopBackOff', 'Container app previous termination, exit 137 OOMKilled');
    expect(match).toMatchObject({ ruleId: 'rule.kubernetes.oom_killed', confidence: 1 });
  });

  it('does not read a container name out of prose', () => {
    expect(evaluate('Failed to pull container image "nginx:nope": ErrImagePull').rootCause).not.toContain("'image'");
  });

  it('recognises the scheduler message and repeats its reason', () => {
    const match = evaluate("0/3 nodes are available: 3 node(s) didn't match Pod's node affinity/selector. preemption: 0/3");
    expect(match.ruleId).toBe('rule.kubernetes.failed_scheduling');
    expect(match.rootCause).toContain('node affinity/selector');
    expect(match.rootCause).not.toContain('resource exhaustion');
  });
});
