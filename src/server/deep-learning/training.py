"""Build and retrain models for the app.

Build (Build page): labelled mmt-probe reports -> flow features -> train / validation / test ->
SAE-dense -> result files under trainings/<id>/ and models/<id>.h5.

Splitting never mixes flows of one capture between training and test at random: flows of a capture
are near-duplicates of each other (one scan or flood produces thousands), so a random row split
measures memory, not detection. With at least two reports per class, whole reports go to training
or test; otherwise each report is split in time (its first `training_ratio` of flows train). The
last 20% (in time) of each training part is kept for early stopping and the alert threshold.
Classes are balanced with weights instead of throwing flows away, and very large captures are
sampled down to MAX_FLOWS_PER_REPORT so one flood does not drown everything else.
"""
import json
import os
import shutil
import time

import numpy as np
import pandas as pd

import features as fv
import models
import paths
from evaluation import save_reports

LABEL = 'malware'
MAX_FLOWS_PER_REPORT = int(os.environ.get('MAIP_MAX_FLOWS_PER_REPORT', 20000))
VAL_FRACTION = 0.2


def parameters(training_parameters):
    """Training parameters from the Build/Retrain pages; the older SAE-CNN names still work."""
    tp = training_parameters or {}
    return {
        'epochs': tp.get('epochs', tp.get('nb_epoch_cnn')),
        'batch_size': tp.get('batch_size', tp.get('batch_size_cnn')),
        'feature_set': tp.get('feature_set') or fv.DEFAULT_FEATURE_SET,
    }


def load_report(csv_path, is_attack, feature_set, max_flows=MAX_FLOWS_PER_REPORT, seed=0):
    """Flows of one report, labelled, in time order, sampled down to max_flows."""
    ips, feats = fv.extract_set(csv_path, feature_set)
    df = feats.assign(t0=ips['t0'].values)
    if max_flows and len(df) > max_flows:
        df = df.sample(max_flows, random_state=seed)
    df = df.sort_values('t0', kind='mergesort').reset_index(drop=True)
    df[LABEL] = 1 if is_attack else 0
    df['report'] = os.path.basename(csv_path)
    return df


def _time_split(df, fraction):
    k = int(round(len(df) * fraction))
    return df.iloc[:k], df.iloc[k:]


def split(reports, training_ratio, seed=0):
    """(train, val, test) from a list of per-report frames (see module docstring)."""
    by_class = {c: [r for r in reports if len(r) and r[LABEL].iat[0] == c] for c in (0, 1)}
    if any(not v for v in by_class.values()):
        raise ValueError('select at least one normal and one malicious dataset')
    train_parts, test_parts = [], []
    if all(len(v) >= 2 for v in by_class.values()):
        rng = np.random.default_rng(seed)
        for group in by_class.values():
            order = rng.permutation(len(group))
            n_train = min(len(group) - 1, max(1, int(round(len(group) * training_ratio))))
            train_parts += [group[i] for i in order[:n_train]]
            test_parts += [group[i] for i in order[n_train:]]
    else:
        for r in reports:
            a, b = _time_split(r, training_ratio)
            train_parts.append(a)
            test_parts.append(b)
    fit_parts, val_parts = zip(*[_time_split(r, 1 - VAL_FRACTION) for r in train_parts])
    cat = lambda parts: pd.concat([p for p in parts if len(p)], ignore_index=True)
    return cat(fit_parts), cat(val_parts), cat(test_parts)


def _samples(df, feature_names):
    """Train/Test_samples.csv layout: flow keys, features, label last (pages and retrain rely on it)."""
    return df[fv.KEYS + list(feature_names) + [LABEL]]


def _finish(detector, test_df, out_dir, model_copy=None):
    X_test = detector.matrix(test_df)
    t0 = time.time()
    scores = detector.scores(X_test)
    predict_seconds = time.time() - t0
    metrics = save_reports(out_dir, test_df[LABEL].values, scores)
    detector.save(out_dir)
    with open(os.path.join(out_dir, 'time_stats.txt'), 'w') as f:
        f.write(str(predict_seconds))
    with open(os.path.join(out_dir, 'metrics.json'), 'w') as f:
        json.dump(metrics, f, indent=1, default=float)
    if model_copy:
        shutil.copy(os.path.join(out_dir, 'model.h5'), model_copy)
    print(f"Test: recall {metrics['recall']}, false-positive rate {metrics['fpr']}, "
          f"threshold {detector.meta['threshold']:.4f} (calibrated to 0.5)")
    return metrics


def build(build_id, config_path):
    """Train a model from trainings/<build_id>/build-config.json (written by the server)."""
    with open(config_path) as f:
        config = json.load(f)
    p = parameters(config.get('training_parameters'))
    ratio = float(config.get('training_ratio', 0.7))
    t_dir = paths.training_dir(build_id)
    datasets_dir = paths.ensure(os.path.join(t_dir, 'datasets'))
    results_dir = paths.ensure(os.path.join(t_dir, 'results'))

    reports = []
    for d in config['datasets']:
        r = load_report(d['csvPath'], d['isAttack'], p['feature_set'])
        print(f"{os.path.basename(d['csvPath'])}: {len(r)} flows ({'malicious' if d['isAttack'] else 'normal'})")
        reports.append(r)
    train_df, val_df, test_df = split(reports, ratio)
    names = fv.FEATURE_SETS[p['feature_set']]
    print(f'Flows: {len(train_df)} train, {len(val_df)} validation, {len(test_df)} test')
    _samples(pd.concat([train_df, val_df], ignore_index=True), names).to_csv(
        os.path.join(datasets_dir, 'Train_samples.csv'), index=False)
    _samples(test_df, names).to_csv(os.path.join(datasets_dir, 'Test_samples.csv'), index=False)

    X = lambda df: fv.clean(df, names).values
    detector = models.train(X(train_df), train_df[LABEL].values, X(val_df), val_df[LABEL].values,
                            names, p['feature_set'], epochs=p['epochs'], batch_size=p['batch_size'])
    _finish(detector, test_df, results_dir, os.path.join(paths.ensure(paths.MODELS_DIR), build_id + '.h5'))
    return build_id


def infer_feature_set(columns):
    cols = [c for c in columns if c not in fv.KEYS + [LABEL]]
    for name, names in fv.FEATURE_SETS.items():
        if cols == list(names):
            return name
    return 'custom'


def retrain(train_csv, test_csv, out_dir, training_parameters=None, seed=0):
    """Train again on given Train/Test_samples-style CSVs (e.g. a poisoned training set). The
    validation part comes from the same, possibly poisoned, labels: threshold_rule 'balanced'."""
    p = parameters(training_parameters)
    train = pd.read_csv(train_csv)
    test = pd.read_csv(test_csv)
    names = [c for c in train.columns if c not in fv.KEYS + [LABEL]]
    rng = np.random.default_rng(seed)
    is_val = rng.random(len(train)) < VAL_FRACTION
    fit, val = train[~is_val], train[is_val]
    X = lambda df: fv.clean(df, names).values
    detector = models.train(X(fit), fit[LABEL].values, X(val), val[LABEL].values, names,
                            infer_feature_set(train.columns), threshold_rule='balanced',
                            epochs=p['epochs'], batch_size=p['batch_size'])
    paths.ensure(out_dir)
    return _finish(detector, test, out_dir)
