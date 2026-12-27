"""Name the likely cause of a crash.  Usage: some-command 2>&1 | python3 predict.py   or   python3 predict.py crash.log"""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent)); sys.dont_write_bytecode = True
from crashlog import Model
m = Model(Path(__file__).parent / 'results-kaggle-cpu/model_v3.npz')
text = Path(sys.argv[1]).read_text(errors='replace') if len(sys.argv) > 1 else sys.stdin.read()
label, p = m.predict(text.strip()) if text.strip() else ('unknown', 1.0)
print(f"Likely cause: {label.replace('_', ' ')} ({p:.0%} sure)" if label != 'unknown' and p >= .6 else f"No clear cause (best guess: {label.replace('_', ' ')}, {p:.0%})")
