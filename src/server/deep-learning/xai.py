"""SHAP and LIME explanations of a model's P(malicious), written to xai/<model>/ for the XAI pages.

Inputs are scaled with the model's own preprocessing (model.json) and explanations are of the
calibrated score (0.5 = alert threshold). Outputs:
  Malware_importance_values.json    [{feature, importance_value}]   (SHAP, global or one flow)
  Malware_lime_explanations.json    [{feature: "<condition>", value}] (LIME)
  Malware_lime_values.json          [{feature, value}]
  instance_probs.json               {normal, malware}                (one flow)
  time_stats_shap.txt / time_stats_lime.txt                          seconds taken

With out_dir (queued jobs: xai/<model>/<jobId>/), the explanation files are also written there, so
that concurrent users each read their own results; the per-model files stay for older callers.
"""
import json
import os
import time
import warnings

import numpy as np
import pandas as pd

import models
import paths

LABEL = 'malware'
CLASSES = ['Normal', 'Malware']


class Bundle:
    """A model with its training/test samples, scaled, for explainers."""

    def __init__(self, model_id):
        self.name = paths.model_name(model_id)
        self.detector = models.load(model_id)
        self.features = self.detector.features
        d = paths.datasets_dir(model_id)
        self.train = pd.read_csv(os.path.join(d, 'Train_samples.csv'))
        self.test = pd.read_csv(os.path.join(d, 'Test_samples.csv'))
        self.X_train = self.detector.pre.transform(self.detector.matrix(self.train))
        self.X_test = self.detector.pre.transform(self.detector.matrix(self.test))
        self.out_dir = paths.ensure(os.path.join(paths.XAI_DIR, self.name))

    def proba(self, Xs):
        """[P(normal), P(malicious)] for scaled rows (what LIME expects)."""
        p = self.detector.scores_scaled(np.atleast_2d(Xs))
        return np.column_stack([1 - p, p])

    def malware(self, Xs):
        return self.detector.scores_scaled(np.atleast_2d(Xs))

    def scaled_instance(self, values):
        """One flow given as {feature: value} (extra keys ignored) or a list in feature order."""
        if isinstance(values, dict):
            row = [float(values.get(f, 0) or 0) for f in self.features]
        elif isinstance(values, (list, tuple)):
            if len(values) != len(self.features):
                raise ValueError(f'expected {len(self.features)} values, got {len(values)}')
            row = [float(v) for v in values]
        else:
            raise ValueError('instance must be an object {feature: value} or a list of values')
        return self.detector.pre.transform(np.array([row]))

    def write(self, name, payload, out_dir=None, model_dir=True):
        """Write xai/<model>/<name> (unless model_dir is False), and <out_dir>/<name> when given."""
        dirs = ([self.out_dir] if model_dir else []) + ([paths.ensure(out_dir)] if out_dir else [])
        for d in dirs:
            tmp = os.path.join(d, f'.{name}.tmp')
            with open(tmp, 'w') as f:
                json.dump(payload, f)
            os.replace(tmp, os.path.join(d, name))      # readers never see a half-written file

    def background(self, n, seed=0):
        rng = np.random.default_rng(seed)
        n = min(int(n), len(self.X_train))
        return self.X_train[rng.choice(len(self.X_train), n, replace=False)]


_BUNDLES = {}


def bundle(model_id):
    """Bundle of a model, kept while its model and sample files are unchanged (worker process)."""
    d = paths.datasets_dir(model_id)
    files = [os.path.join(paths.results_dir(model_id), 'model.json'),
             os.path.join(d, 'Train_samples.csv'), os.path.join(d, 'Test_samples.csv')]
    stamp = tuple(os.path.getmtime(f) if os.path.exists(f) else None for f in files)
    name = paths.model_name(model_id)
    hit = _BUNDLES.get(name)
    if hit and hit[0] == stamp:
        return hit[1]
    _BUNDLES.clear()                      # one at a time: samples can be large
    b = Bundle(model_id)
    _BUNDLES[name] = (stamp, b)
    return b


def flow_instance(prediction_dir, session_id, direction=None):
    """Feature values {feature: value} of one flow of a prediction (Predict page -> XAI), read from
    attacks.csv if present, else predictions.csv. Without a direction, the first flow of the session."""
    for name in ('attacks.csv', 'predictions.csv'):
        path = os.path.join(prediction_dir, name)
        if not os.path.isfile(path):
            continue
        df = pd.read_csv(path)
        rows = df[df['ip.session_id'].astype(str) == str(session_id).strip()]
        if direction is not None and len(rows):
            rows = rows[rows['meta.direction'].astype(str) == str(direction)]
        if len(rows):
            row = rows.iloc[0].drop(labels=['ip.session_id', 'meta.direction', 'ip', 'malware_prob', LABEL],
                                    errors='ignore')
            return {k: float(v) if pd.notna(v) else 0.0 for k, v in pd.to_numeric(row, errors='coerce').items()}
    raise ValueError(f'flow {session_id} not found in {prediction_dir}')


def _timed(b, stats_file, fn):
    t0 = time.time()
    fn()
    with open(os.path.join(b.out_dir, stats_file), 'w') as f:
        f.write(str(time.time() - t0))


def _shap_pairs(features, values, limit=None):
    pairs = sorted(zip(features, values), key=lambda x: abs(x[1]), reverse=True)
    return [{'feature': f, 'importance_value': float(v)} for f, v in pairs[:limit]]


def shap_global(model_id, n_background=50, n_explained=50, max_display=20, out_dir=None):
    """Mean |SHAP value| per feature over a sample of test flows."""
    import shap
    b = bundle(model_id)

    def run():
        explainer = shap.KernelExplainer(b.malware, b.background(n_background))
        rng = np.random.default_rng(1)
        rows = b.X_test[rng.choice(len(b.X_test), min(int(n_explained), len(b.X_test)), replace=False)]
        with warnings.catch_warnings():
            warnings.filterwarnings('ignore')
            values = np.asarray(explainer.shap_values(rows, silent=True))
        b.write('Malware_importance_values.json', _shap_pairs(b.features, np.abs(values).mean(axis=0)), out_dir)
    _timed(b, 'time_stats_shap.txt', run)
    print('SHAP explanations generated successfully')


def shap_instance(model_id, instance, max_features=20, out_dir=None):
    """SHAP values of one flow, plus its probabilities."""
    import shap
    b = bundle(model_id)
    x = b.scaled_instance(instance)
    explainer = shap.KernelExplainer(b.malware, b.background(100))
    with warnings.catch_warnings():
        warnings.filterwarnings('ignore')
        values = np.asarray(explainer.shap_values(x, nsamples='auto', silent=True)).reshape(-1)
    b.write('Malware_importance_values.json', _shap_pairs(b.features, values, int(max_features)), out_dir)
    p = float(b.malware(x)[0])
    b.write('instance_probs.json', {'normal': 1 - p, 'malware': p}, out_dir)
    print('SHAP instance explanation generated successfully')


def _lime(b, x, n_features, out_dir=None):
    from lime.lime_tabular import LimeTabularExplainer
    explainer = LimeTabularExplainer(b.X_train, training_labels=b.train[LABEL].values, mode='classification',
                                     class_names=CLASSES, feature_names=b.features, discretize_continuous=True,
                                     random_state=0)
    exp = explainer.explain_instance(x.reshape(-1), b.proba, labels=(1,), num_features=len(b.features))
    conditions = exp.as_list(label=1)
    b.write('Malware_lime_explanations.json', [{'feature': c, 'value': float(v)} for c, v in conditions], out_dir)
    b.write('Malware_lime_values.json', [{'feature': b.features[i], 'value': float(v)} for i, v in exp.as_map()[1]],
            out_dir)


def lime_sample(model_id, sample_id, n_features=10, out_dir=None):
    """LIME for row `sample_id` of the model's Test_samples.csv."""
    b = bundle(model_id)
    idx = int(sample_id)
    if not 0 <= idx < len(b.X_test):
        raise ValueError(f'sample {idx} is out of range (the test set has {len(b.X_test)} flows)')
    _timed(b, 'time_stats_lime.txt', lambda: _lime(b, b.X_test[idx], n_features, out_dir))
    p = float(b.malware(b.X_test[idx])[0])
    # the sample's probabilities for the job only: xai/<model>/instance_probs.json is the last flow's
    b.write('instance_probs.json', {'normal': 1 - p, 'malware': p}, out_dir, model_dir=False)
    print('LIME explanations generated successfully')


def lime_instance(model_id, instance, n_features=10, out_dir=None):
    """LIME for one flow given as {feature: value}."""
    b = bundle(model_id)
    x = b.scaled_instance(instance)
    _timed(b, 'time_stats_lime.txt', lambda: _lime(b, x, n_features, out_dir))
    p = float(b.malware(x)[0])
    b.write('instance_probs.json', {'normal': 1 - p, 'malware': p}, out_dir)
    print('LIME instance explanation generated successfully')

