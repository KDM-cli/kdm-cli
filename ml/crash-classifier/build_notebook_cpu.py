"""Put the version 2 files into one self-contained private Kaggle notebook that trains on CPU."""
import json, sys
from pathlib import Path
here, out = Path(__file__).parent, Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
code = lambda s: {'cell_type': 'code', 'metadata': {}, 'execution_count': None, 'outputs': [], 'source': s.splitlines(True)}
md = lambda s: {'cell_type': 'markdown', 'metadata': {}, 'source': s.splitlines(True)}
cells = [md('# KDM crash-cause classifier, version 2 (CPU)\nNames the likely cause of a container crash from its last log lines.\n\nTrained on synthetic logs plus a few hand-labelled public GitHub logs. A separate set of GitHub logs is kept out of this notebook for the final test.')]
for f in ('dataset.py', 'dataset_extra.py', 'crashlog.py', 'github_dev.jsonl', 'real_errors.jsonl'): cells.append(code(f'%%writefile {f}\n' + (here / f).read_text()))
cells += [md('## Training'), code((here / 'train_cpu.py').read_text())]
(out / 'crash-classifier.ipynb').write_text(json.dumps({'cells': cells, 'metadata': {'kernelspec': {'name': 'python3', 'display_name': 'Python 3', 'language': 'python'}, 'language_info': {'name': 'python'}}, 'nbformat': 4, 'nbformat_minor': 4}))
(out / 'kernel-metadata.json').write_text(json.dumps({'id': sys.argv[2] + '/kdm-crash-cause-classifier', 'title': 'KDM crash cause classifier', 'code_file': 'crash-classifier.ipynb', 'language': 'python', 'kernel_type': 'notebook',
    'is_private': True, 'enable_gpu': False, 'enable_tpu': False, 'enable_internet': False, 'dataset_sources': [], 'competition_sources': [], 'kernel_sources': []}, indent=1))
