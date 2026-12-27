"""Write the trained model as JSON for kdm. The patterns come from crashlog.py, so both versions use the same ones."""
import base64, json, sys, zlib
from pathlib import Path
import numpy as np
import crashlog as c
z = np.load('results-kaggle-cpu/model_v3.npz')
out = dict(labels=[str(x) for x in z['labels']], size=int(z['dim']), scale=float(z['scale']), bias=[round(float(x), 5) for x in z['b']], temperature=round(float(z['temperature']), 4),
    threshold=max(.6, float(z['threshold'])), stack=c.STACK.pattern, error=c.ERR.pattern, prefix=c.PIPE.pattern, stop=sorted(c.STOP), rules=[[l, p.pattern] for l, p in c.RULES],
    weights=base64.b64encode(zlib.compress(z['w'].tobytes(), 9)).decode())
assert bool(z['chars']) and bool(z['rules']); Path(sys.argv[1]).write_text(json.dumps(out, indent=1) + '\n')
