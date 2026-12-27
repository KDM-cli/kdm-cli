"""Final test on GitHub crash logs from projects that training never saw. Compares the rules, the model and, when its file is present, version 1."""
import functools, json, os, re, sys, time
import numpy as np
from crashlog import Model, rule
rows = [json.loads(l) for l in open('github_holdout.jsonl')]; Y = [r['label'] for r in rows]
V1 = os.path.exists('results-cpu/model.npz')
if V1: z = np.load('results-cpu/model.npz'); lab = [str(x) for x in z['labels']]; W, B = z['w'] * float(z['scale_w']), z['b'] * float(z['scale_b'])
@functools.lru_cache(None)
def h(s):
    v = 2166136261
    for b in s.encode(): v = ((v ^ b) * 16777619) & 0xffffffff
    return v % 4096
def v1(text):   # same features as train.py
    x = np.zeros(4096)
    for line in text.split('\n'):
        line = re.sub(r'([a-z])([A-Z])', r'\1 \2', line[:300]); ws = re.findall(r'[a-z]+|\d+', re.sub(r'\d+', '0', line.lower()))
        for w in ws: x[[h('w:' + w)] + ([h('c:' + w[i:i+4]) for i in range(len(w) - 3)] if len(w) > 5 else [])] = 1
        for a, b in zip(ws, ws[1:]): x[h('p:' + a + ' ' + b)] = 1
    s = np.einsum('i,ij->j', x / np.sqrt(max(x.sum(), 1)) * 4, W) + B; assert np.isfinite(s).all(); p = np.exp(s - s.max()); p /= p.sum(); return lab[p.argmax()], float(p.max())
m = Model('results-kaggle-cpu/model_v3.npz')
def old(t): r = rule(t); return (r, 1.0) if r != 'unknown' else v1(t)
ways = {'rules': (lambda t: (rule(t), 1.0), 0), **({'v1 (rules, then model)': (old, .7)} if V1 else {}), 'new': (m.predict, .6)}
clear = sum(y != 'unknown' for y in Y); print(len(Y), 'logs,', clear, 'with a clear cause,', len(Y) - clear, 'without'); out = {}
for tail in (40, 5):
    for name, (f, cut) in ways.items():
        P = [f('\n'.join(r['text'].split('\n')[-tail:])) for r in rows]
        shown = [(p, y) for (p, c), y in zip(P, Y) if p != 'unknown' and c >= cut]; ok = sum(p == y for p, y in shown)
        out[f'{name}, {tail} lines'] = d = dict(accuracy=round(np.mean([p == y for (p, _), y in zip(P, Y)]), 3), hints_shown=len(shown), hints_right=round(ok / max(len(shown), 1), 3), causes_found=round(ok / clear, 3), false_hints_no_cause=sum(y == 'unknown' for _, y in shown))
        print(f'{tail:2} lines {name:24}', d)
json.dump(out, open('results-kaggle-cpu/final_test_v3.json', 'w'), indent=1)
t = time.time(); [m.predict(r['text']) for r in rows]; print(f'time per log: {(time.time()-t)/len(rows)*1000:.2f} ms')
for r in rows:
    p, c = m.predict(r['text'])
    if p != r['label']: print(f"  {r['label']} -> {p} {c:.2f}{' SHOWN' if p != 'unknown' and c >= .6 else ''}")
