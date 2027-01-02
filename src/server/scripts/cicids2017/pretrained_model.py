"""Train the app's pretrained CIC-IDS2017 model and install it like a model built from the Build page.

Same data as the "all" experiment (one model for DoS/DDoS, PortScan, brute force, web attacks and
bot; DoS Hulk and SQL injection are kept out as unseen attacks), same features (the app's "context"
set = evaluate.py's context-dst) and the app's own training code (models.train), so the model
behaves as the experiment reported.

Writes, under src/server/deep-learning/:
  models/<id>.h5
  trainings/<id>/build-config.json, buildingStatus.json
  trainings/<id>/datasets/Train_samples.csv, Test_samples.csv   small stratified samples for the
      Dataset, XAI, attacks and retrain pages (the full data stays in the CIC folder)
  trainings/<id>/results/   model.h5, model.json, reports of the Test_samples sample, and
      evaluation_full_test.json: metrics on the whole test part, per attack and for unseen attacks

Usage: python pretrained_model.py [--experiment all] [--model-id sae-dense-cicids2017] [--epochs 15]
One model per attack family: --experiment dos --model-id sae-dense-cicids2017-dos (likewise portscan,
bruteforce, web, bot).
"""
import argparse
import json
import os
import shutil
import sys
import time

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import evaluate  # noqa: E402  (puts deep-learning/ on the path)
import features as fv  # noqa: E402
import models  # noqa: E402
import paths  # noqa: E402
import training  # noqa: E402
from evaluation import binary_metrics  # noqa: E402

FEATURE_SET = 'context'
# what each experiment's model detects (experiments.json has the windows)
SCOPES = {
    'all': 'one model for DoS/DDoS, PortScan, brute force, web attacks and bot',
    'dos': 'DoS/DDoS only (LOIC DDoS, GoldenEye, Slowloris, Slowhttptest)',
    'ddos': 'DDoS only (LOIC)',
    'portscan': 'PortScan only (nmap)',
    'bruteforce': 'brute force only (FTP-Patator, SSH-Patator)',
    'web': 'web attacks only (brute force, XSS)',
    'bot': 'botnet only (Ares)',
}
LABEL = training.LABEL


def stratified(df, n, seed):
    """n flows, half normal and half malicious, malicious ones spread over attack types."""
    normal, attack = df[df[LABEL] == 0], df[df[LABEL] == 1]
    parts = [normal.sample(min(n // 2, len(normal)), random_state=seed)]
    per_type = max(1, (n - n // 2) // max(1, attack['attack'].nunique()))
    for _, g in attack.groupby('attack'):
        parts.append(g.sample(min(per_type, len(g)), random_state=seed))
    return pd.concat(parts).sample(frac=1, random_state=seed).reset_index(drop=True)


def per_attack(df, scores):
    out = {}
    for name, g in df.groupby('attack'):
        s = scores[g.index.values]
        key = 'false_alarm_rate' if (g[LABEL] == 0).all() else 'recall'
        out[str(name)] = {'flows': int(len(g)), key: float((s >= 0.5).mean())}
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--experiment', default='all')
    ap.add_argument('--model-id', default='sae-dense-cicids2017')
    ap.add_argument('--epochs', type=int, default=15)
    ap.add_argument('--batch-size', type=int, default=512)
    ap.add_argument('--max-flows-per-window', type=int, default=5000)
    ap.add_argument('--train-samples', type=int, default=3000, help='flows kept in Train_samples.csv')
    ap.add_argument('--test-samples', type=int, default=1500, help='flows kept in Test_samples.csv')
    ap.add_argument('--seed', type=int, default=0)
    a = ap.parse_args()

    split = json.load(open(os.path.join(evaluate.CIC_DIR, 'splits', a.experiment + '.json')))
    cap = a.max_flows_per_window
    data = {p: evaluate.load_frame(split, p, 'context-dst', True, cap if p in ('train', 'val') else 0, a.seed)
            for p in ('train', 'val', 'test', 'generalization')}
    for p, d in data.items():
        if d is not None:
            print(f'[data] {p}: {len(d)} flows, {int(d[LABEL].sum())} malicious')
    names = fv.FEATURE_SETS[FEATURE_SET]
    X = lambda df: fv.clean(df, names).values

    t0 = time.time()
    detector = models.train(X(data['train']), data['train'][LABEL].values, X(data['val']), data['val'][LABEL].values,
                            names, FEATURE_SET, epochs=a.epochs, batch_size=a.batch_size, seed=a.seed)
    fit_s = time.time() - t0
    detector.meta['trained_on'] = f'CIC-IDS2017, experiment "{a.experiment}" (scripts/cicids2017)'

    full = {'experiment': a.experiment, 'fit_seconds': round(fit_s, 1), 'threshold_raw': detector.meta['threshold']}
    for p in ('test', 'generalization'):
        d = data[p]
        if d is None:
            continue
        d = d.reset_index(drop=True)
        scores = detector.scores(X(d))
        full[p] = {**binary_metrics(d[LABEL].values, scores, 0.5), 'per_attack': per_attack(d, scores)}
        m = full[p]
        print(f'[{p}] recall {m["recall"]:.4f}  false-positive rate {m["fpr"]:.4f}')
        for k, v in m['per_attack'].items():
            print(f'    {k}: {v}')

    # app layout
    mid = a.model_id
    t_dir = paths.training_dir(mid)
    if os.path.exists(t_dir):
        shutil.rmtree(t_dir)
    datasets_dir = paths.ensure(os.path.join(t_dir, 'datasets'))
    results_dir = paths.ensure(os.path.join(t_dir, 'results'))
    train_s = stratified(pd.concat([data['train'], data['val']], ignore_index=True), a.train_samples, a.seed)
    test_s = stratified(data['test'], a.test_samples, a.seed)
    training._samples(train_s, names).to_csv(os.path.join(datasets_dir, 'Train_samples.csv'), index=False)
    training._samples(test_s, names).to_csv(os.path.join(datasets_dir, 'Test_samples.csv'), index=False)
    training._finish(detector, test_s, results_dir, os.path.join(paths.ensure(paths.MODELS_DIR), mid + '.h5'))
    with open(os.path.join(results_dir, 'evaluation_full_test.json'), 'w') as f:
        json.dump(full, f, indent=1)

    windows = lambda part: sorted(set(split.get(part, [])))
    build_config = {
        'description': f'Pretrained on CIC-IDS2017: {SCOPES.get(a.experiment, a.experiment)}. Train_samples/Test_samples '
                       'are small samples; metrics on the whole test part are in results/evaluation_full_test.json.',
        'datasets': [{'csvPath': f'cicids2017/features/{n}.csv', 'isAttack': '-benign-' not in n}
                     for n in windows('train') + windows('val')],
        'training_ratio': 0.7,
        'training_parameters': {'feature_set': FEATURE_SET, 'epochs': a.epochs, 'batch_size': a.batch_size},
    }
    now = int(time.time() * 1000)
    with open(os.path.join(t_dir, 'build-config.json'), 'w') as f:
        json.dump(build_config, f, indent=1)
    with open(os.path.join(t_dir, 'buildingStatus.json'), 'w') as f:
        json.dump({'isRunning': False, 'lastBuildAt': now, 'lastBuildId': mid, 'config': build_config}, f)
    print(f'Installed {mid}: {paths.MODELS_DIR}/{mid}.h5, {t_dir}')


if __name__ == '__main__':
    main()
