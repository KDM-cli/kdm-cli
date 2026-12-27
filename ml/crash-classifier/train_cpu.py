"""Version 2: a sparse linear model, trained on CPU. Every choice uses cross-validation by template and by project."""
import json, os, time, warnings
from pathlib import Path
import numpy as np, scipy.sparse as sp
from joblib import Parallel, delayed
from sklearn.linear_model import LogisticRegression
from crashlog import grams, hashed, rule, Model
from dataset import LABELS
from dataset_extra import build2
warnings.filterwarnings('ignore')

QUICK = bool(os.environ.get('QUICK')); OUT = Path('/kaggle/working') if Path('/kaggle/working').exists() else Path(os.environ.get('OUT', 'out')); OUT.mkdir(exist_ok=True)
JOBS, ID, T0 = min(4, os.cpu_count()), {l: i for i, l in enumerate(LABELS)}, time.time()
log = lambda *a: print(f'[{time.time()-T0:5.0f}s]', *a, flush=True)
read = lambda p: [json.loads(l) for l in open(p)]
syn, gh, prog = build2(4 if QUICK else 14), read('github_dev.jsonl'), read('real_errors.jsonl')
texts = [t for t, _, _ in syn] + [r['text'] for r in gh] + [r['text'] for r in prog]
y = np.array([ID[l] for _, l, _ in syn] + [ID[r['label']] for r in gh + prog])
n, g, N = len(syn), len(gh), len(texts); part = np.r_[np.zeros(n, int), np.ones(g, int), np.full(len(prog), 2)]
K = 4; rng = np.random.default_rng(0); tid = np.array([t for *_, t in syn])
fold = np.r_[rng.permutation(tid.max() + 1)[tid] % K, rng.permutation(g) % K, np.full(len(prog), -1)]   # local programs are never trained on
log(f'{n} synthetic logs from {tid.max()+1} templates, {g} GitHub logs, {len(prog)} local program errors, {JOBS} CPU cores')

def bags(chars, rules, tails):
    def one(ix): return [grams(texts[i], chars, tails[i], rules) for i in ix]
    return sum(Parallel(JOBS)(delayed(one)(ix) for ix in np.array_split(np.arange(N), JOBS)), [])
def matrix(b, dim):
    rows = [hashed(x, dim) for x in b]
    return sp.csr_matrix((np.concatenate([list(v.values()) for v in rows]).astype(np.float64), np.concatenate([list(v) for v in rows]).astype(np.int32), np.cumsum([0] + [len(v) for v in rows])), (len(rows), dim))
def fit(X, rows, C, real_w):
    w = np.where(part[rows] == 1, real_w, 1.0)
    return LogisticRegression(C=C, max_iter=300, tol=1e-3).fit(X[rows], y[rows], sample_weight=w)
def f1(t, z): return float(np.mean([2 * ((t == c) & (z == c)).sum() / max((t == c).sum() + (z == c).sum(), 1) for c in np.unique(t)]))
def crossval(X, C, real_w):
    """Out-of-fold probabilities. Local programs get the average of the fold models."""
    P = np.zeros((N, len(LABELS)))
    for k in range(K):
        m = fit(X, np.where((fold >= 0) & (fold != k))[0], C, real_w)
        P[fold == k] = m.predict_proba(X[fold == k]); P[part == 2] += m.predict_proba(X[part == 2]) / K
    return P
def scores(z): return dict(synthetic_f1=f1(y[:n], z[:n]), github=float((z == y)[part == 1].mean()), programs=float((z == y)[part == 2].mean()))
show = lambda s: '  '.join(f'{k} {v:.3f}' for k, v in s.items())

# Half of the synthetic logs are seen through a short window, as kdm shows only a few lines.
tails = np.where(rng.random(N) < .3, 10, 40); tails[n:] = 40
R = np.array([ID[rule(t)] for t in texts]); log('hand-written rules      ', show(scores(R)))
B = {(c, r): bags(c, r, tails) for c, r in ((True, True), (True, False), (False, True))}; log('features ready')
configs = [(True, True, 8192, 10, 3), (True, True, 4096, 10, 3), (True, True, 2048, 10, 3), (False, True, 8192, 10, 3), (True, False, 8192, 10, 3), (True, True, 8192, 2, 3), (True, True, 8192, 30, 3), (True, True, 8192, 10, 1), (True, True, 8192, 10, 8), (True, True, 16384, 10, 3)]
if QUICK: configs = configs[:2]
XS = {(c, r, d): matrix(B[c, r], d) for c, r, d, *_ in configs}
def trial(cfg):
    c, r, d, C, w = cfg; P = crossval(XS[c, r, d], C, w); return P, scores(P.argmax(1))
res = Parallel(JOBS)(delayed(trial)(c) for c in configs)
for cfg, (_, s) in zip(configs, res): log('chars={} rules={} size={:5} C={:2} real_weight={}'.format(*map(lambda v: int(v), cfg)), show(s))
# Choose on template folds and project folds together. Prefer the smaller model within half a point.
total = np.array([(s['synthetic_f1'] + s['github']) / 2 for _, s in res]); ok = np.where(total >= total.max() - .005)[0]
best = min(ok, key=lambda i: (configs[i][2], -total[i])); chars, rules, dim, C, real_w = configs[best]; P = res[best][0]; log('chosen', configs[best])

# Confidence: scale it on out-of-fold GitHub logs, then pick the lowest cut-off that is right 90% of the time.
real = part == 1; L = np.log(P[real] + 1e-9)
def nll(t): q = L * t; q -= q.max(1, keepdims=True); q -= np.log(np.exp(q).sum(1, keepdims=True)); return -q[np.arange(g), y[real]].mean()
temp = min(np.linspace(.3, 2.5, 45), key=nll); q = np.exp(L * temp); q /= q.sum(1, keepdims=True); z = q.argmax(1); named = z != ID['unknown']
def at(t): k = named & (q.max(1) >= t); return k.sum(), (z == y[real])[k].mean() if k.any() else 0
cut = next((t for t in np.arange(.3, .96, .05) if at(t)[1] >= .9), .95)
log(f'temperature {temp:.2f}, cut-off {cut:.2f}: names a cause in {at(cut)[0]} of {g} GitHub logs, {at(cut)[1]:.0%} right')

final = fit(XS[chars, rules, dim], np.where(part < 2)[0], C, real_w); W = final.coef_.T
W = np.where(np.abs(W) < np.abs(W).max() * .004, 0, W); scale = np.abs(W).max() / 127
np.savez_compressed(OUT / 'model_v2.npz', labels=np.array(LABELS), dim=dim, w=np.round(W / scale).astype(np.int8), scale=np.float32(scale), b=final.intercept_.astype(np.float32), temperature=temp, threshold=cut, chars=chars, rules=rules)
m = Model(OUT / 'model_v2.npz'); prog_t = [r['text'] for r in prog]; t = time.time(); small = [m.predict(x) for x in prog_t]; ms = (time.time() - t) * 1000 / len(prog_t)
full = final.predict(XS[chars, rules, dim][part == 2]); same = np.mean([ID[a] == b for a, (b) in zip([s[0] for s in small], full)])
out = dict(rules_only=scores(R), chosen=dict(chars=chars, rules=rules, size=dim, C=C, real_weight=real_w), cross_validated=res[best][1], final_on_local_programs=float(np.mean([ID[s[0]] == t for s, t in zip(small, y[part == 2])])),
    cutoff=float(cut), size_kb=round((OUT / 'model_v2.npz').stat().st_size / 1024), ms_per_log=round(ms, 2), int8_agrees=float(same), cpu_cores=JOBS, seconds=round(time.time() - T0))
(OUT / 'metrics_v2.json').write_text(json.dumps(out, indent=1)); print(json.dumps(out, indent=1))
