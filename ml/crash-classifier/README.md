# Crash cause model

A small linear model that names the likely cause of a container crash from its last log lines. KDM runs it in [`src/remediation/crash-cause.ts`](../../src/remediation/crash-cause.ts) with the weights in `crash-cause-model.json`. This folder is only needed to retrain it, and it is not part of the npm package.

| File | Purpose |
|---|---|
| `dataset.py`, `dataset_extra.py` | Synthetic crash logs, made from 651 error wordings in 15 classes |
| `collect_real_errors.py`, `real_errors.jsonl` | Errors from local programs that fail on purpose. Only used as a check |
| `crashlog.py` | Features, hand-written rules and the Python version of the model |
| `train_cpu.py` | Cross-validation, training and export. Takes under a minute on 4 cores |
| `build_notebook_cpu.py` | Packs everything into one private Kaggle notebook |
| `export_ts.py` | Writes the JSON file that KDM loads |
| `predict.py` | Try it: `some-command 2>&1 \| python3 predict.py` |
| `evaluate.py` | The test on GitHub logs |

Training and testing also use hand-labelled logs from public GitHub issues, split by project. Their text belongs to other people, so it is not in this repository. To retrain or evaluate, provide `github_dev.jsonl` and `github_holdout.jsonl` with `label`, `url` and `text` on each line.

## Results

On 94 GitHub crash logs from projects that were not used for training:

| | Hand-written rules | Model |
|---|---|---|
| Correct overall | 70% | 81% |
| Clear causes found | 60% | 79% |
| Hints shown that were right | 83% | 89% |

The set is small and was labelled by one reviewer. An earlier version of the model was tested on the same logs, so this is not a fully fresh test. Treat the output as a hint.
