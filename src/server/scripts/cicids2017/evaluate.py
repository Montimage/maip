"""Compare models on a split made by build_dataset.py (features v2), several seeds each.

For every model and seed: train on `train`, pick the alert threshold on `val` for a 1% false-positive
budget, then report once on `test` (flow level and per capture window) and on `generalization`
(attacks never trained on). Results: $CIC_DIR/results/<experiment>/{results.json,report.md}

Usage: evaluate.py [--experiment ddos] [--models rf,hgb,mlp,sae_cnn] [--seeds 5] [--max-fpr 0.01] [--fresh]
(results of models not listed in --models are kept from an earlier run on the same data)
"""
import argparse, json, os, sys, time
import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
DL = os.path.abspath(os.path.join(HERE, '..', '..', 'deep-learning'))
sys.path.insert(0, DL)
import features_v2 as fv                     # noqa: E402
from evaluation import binary_metrics, per_source, threshold_at_fpr   # noqa: E402

CIC_DIR = os.path.expanduser(os.environ.get('CIC_DIR', '~/cicids2017'))


def load(split, part):
    frames = [pd.read_csv(os.path.join(split['features_dir'], n + '.csv')) for n in split.get(part, [])]
    if not frames:
        return None
    df = pd.concat(frames, ignore_index=True)
    return {'X': fv.clean(df).values.astype(np.float32), 'y': df['malware'].values.astype(int),
            'source': df['source'].values, 'attack': df['attack'].values}


# ---------------------------------------------------------------- models
class NNPreprocess:
    """log1p on the heavy-tailed volume/rate features, then min-max to [0, 1] (fit on train only)."""
    def fit(self, X):
        self.log = (X.min(axis=0) >= 0) & (X.max(axis=0) > 1)
        Z = self._log(X)
        self.lo, self.hi = Z.min(axis=0), Z.max(axis=0)
        return self

    def _log(self, X):
        Z = X.copy()
        Z[:, self.log] = np.log1p(Z[:, self.log])
        return Z

    def transform(self, X):
        return np.clip((self._log(X) - self.lo) / np.where(self.hi > self.lo, self.hi - self.lo, 1), 0, 1.5)


def keras_fit(build, train, val, seed, epochs=30, batch=256):
    import tensorflow as tf
    tf.keras.utils.set_random_seed(seed)
    pre = NNPreprocess().fit(train['X'])
    Xt, Xv = pre.transform(train['X']), pre.transform(val['X'])
    pos = train['y'].mean()
    model = build(Xt.shape[1])
    model.compile(optimizer=tf.keras.optimizers.Adam(1e-3), loss='binary_crossentropy')
    model.fit(Xt, train['y'], validation_data=(Xv, val['y']), epochs=epochs, batch_size=batch, verbose=0,
              class_weight={0: 0.5 / (1 - pos), 1: 0.5 / pos},
              callbacks=[tf.keras.callbacks.EarlyStopping(monitor='val_loss', patience=4, restore_best_weights=True)])
    return lambda X: model.predict(pre.transform(X), batch_size=4096, verbose=0).ravel()


def build_mlp(d):
    import tensorflow as tf
    L = tf.keras.layers
    return tf.keras.Sequential([L.Input((d,)), L.Dense(64, activation='relu'), L.Dropout(0.2),
                                L.Dense(32, activation='relu'), L.Dense(1, activation='sigmoid')])


def build_sae_cnn(d):
    """The app's SAE-CNN architecture (sae_cnn.py) with the public Keras API, plus an activation on
    the 512-unit layer. Trained end to end, as the app does (its autoencoder pre-training is off)."""
    import tensorflow as tf
    L = tf.keras.layers
    reg = tf.keras.regularizers

    def autoencoder(name):
        i = L.Input((d,))
        x = i
        for k in range(2):
            x = L.Dense(d, use_bias=False, activity_regularizer=reg.L1L2())(x)
            x = L.LeakyReLU()(x)
            x = L.BatchNormalization()(x)
            x = L.Dropout(0.5)(x)
        x = L.Dense(d, activity_regularizer=reg.L1L2())(x)
        x = L.LeakyReLU()(x)
        x = L.BatchNormalization()(x)
        x = L.Dropout(0.5)(x)
        return tf.keras.Model(i, L.Dense(d, activation='sigmoid')(x), name=name)

    inp = L.Input((d,))
    x = L.Concatenate()([autoencoder('ae_norm')(inp), autoencoder('ae_mal')(inp)])
    x = L.Reshape((2 * d, 1))(x)
    for filters in (32, 64, 128):
        for k in range(2):
            x = L.Conv1D(filters, 1, kernel_regularizer=reg.L2(), kernel_initializer='he_normal')(x)
            x = L.LeakyReLU()(x)
        x = L.MaxPooling1D(2, 2)(x)
        x = L.Dropout(0.5)(x)
    x = L.Flatten()(x)
    x = L.Dense(512, activation='relu')(x)
    return tf.keras.Model(inp, L.Dense(1, activation='sigmoid')(x))


def sk_fit(make, train, val, seed):
    m = make(seed)
    m.fit(train['X'], train['y'])
    return lambda X: m.predict_proba(X)[:, 1]


MODELS = {
    'rf': lambda tr, va, s: sk_fit(lambda seed: __import__('sklearn.ensemble', fromlist=['x']).RandomForestClassifier(
        n_estimators=300, min_samples_leaf=2, class_weight='balanced', n_jobs=2, random_state=seed), tr, va, s),
    'hgb': lambda tr, va, s: sk_fit(lambda seed: __import__('sklearn.ensemble', fromlist=['x']).HistGradientBoostingClassifier(
        max_iter=300, learning_rate=0.1, class_weight='balanced', early_stopping=False, random_state=seed), tr, va, s),
    'mlp': lambda tr, va, s: keras_fit(build_mlp, tr, va, s),
    'sae_cnn': lambda tr, va, s: keras_fit(build_sae_cnn, tr, va, s),
}


def summarize(runs, key, part='test'):
    vals = [r[part][key] for r in runs if r[part].get(key) is not None]
    return (float(np.mean(vals)), float(np.std(vals))) if vals else (None, None)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--experiment', default='ddos')
    ap.add_argument('--models', default='rf,hgb,mlp,sae_cnn')
    ap.add_argument('--seeds', type=int, default=5)
    ap.add_argument('--max-fpr', type=float, default=0.01)
    ap.add_argument('--fresh', action='store_true', help='drop earlier results instead of merging into them')
    a = ap.parse_args()

    split = json.load(open(os.path.join(CIC_DIR, 'splits', a.experiment + '.json')))
    data = {p: load(split, p) for p in ('train', 'val', 'test', 'generalization')}
    for p, d in data.items():
        if d is not None:
            print(f'[data] {p}: {len(d["y"])} flows, {int(d["y"].sum())} malicious, {len(set(d["source"]))} windows')

    results = {'experiment': a.experiment, 'max_fpr': a.max_fpr, 'features': fv.FEATURES,
               'feature_version': fv.FEATURE_VERSION, 'data': {p: None if d is None else {
                   'flows': int(len(d['y'])), 'malicious': int(d['y'].sum()), 'windows': sorted(set(d['source']))}
                   for p, d in data.items()}, 'models': {}}
    out = os.path.join(CIC_DIR, 'results', a.experiment)
    prev_path = os.path.join(out, 'results.json')
    for name in a.models.split(','):
        runs = []
        for seed in range(a.seeds):
            t0 = time.time()
            predict = MODELS[name](data['train'], data['val'], seed)
            fit_s = time.time() - t0
            thr = threshold_at_fpr(data['val']['y'], predict(data['val']['X']), a.max_fpr)
            run = {'seed': seed, 'fit_seconds': round(fit_s, 1), 'threshold': thr,
                   'val': binary_metrics(data['val']['y'], predict(data['val']['X']), thr)}
            ts = predict(data['test']['X'])
            run['test'] = binary_metrics(data['test']['y'], ts, thr)
            run['test_windows'] = per_source(data['test']['source'], data['test']['y'], ts, thr)
            run['test_attacks'] = {att: float((ts[data['test']['attack'] == att] >= thr).mean())
                                   for att in sorted(set(data['test']['attack'])) if att != 'BENIGN'}
            if data['generalization'] is not None:
                gs = predict(data['generalization']['X'])
                run['generalization'] = {att: float((gs[data['generalization']['attack'] == att] >= thr).mean())
                                         for att in sorted(set(data['generalization']['attack']))}
            runs.append(run)
            t = run['test']
            print(f'[{name} seed {seed}] fit {fit_s:.0f}s  test recall {t["recall"]:.4f}  fpr {t["fpr"]:.4f}  '
                  f'pr_auc {t.get("pr_auc", float("nan")):.4f}  gen {run.get("generalization")}')
        results['models'][name] = runs

    if not a.fresh and os.path.exists(prev_path):      # read now, not at start: runs can overlap
        prev = json.load(open(prev_path))
        if all(prev.get(k) == results[k] for k in ('max_fpr', 'features', 'feature_version', 'data')):
            results['models'] = {**{n: r for n, r in prev['models'].items() if n not in results['models']},
                                 **results['models']}
        else:
            print('[merge] earlier results use other data or settings: not merged')
    os.makedirs(out, exist_ok=True)
    json.dump(results, open(os.path.join(out, 'results.json'), 'w'), indent=1, default=float)
    write_report(results, os.path.join(out, 'report.md'))
    print(f'[done] {out}/report.md')


def write_report(res, path):
    fmt = lambda m: '–' if m[0] is None else f'{m[0]:.4f} ± {m[1]:.4f}'
    lines = [f'# {res["experiment"]}: test results (threshold for ≤{res["max_fpr"]:.0%} FPR on validation)', '',
             '| Model | Recall | FPR | ROC-AUC | PR-AUC | Precision @1% attacks | Fit (s) |', '|---|---|---|---|---|---|---|']
    for name, runs in res['models'].items():
        fit = np.mean([r['fit_seconds'] for r in runs])
        lines.append(f'| {name} | {fmt(summarize(runs, "recall"))} | {fmt(summarize(runs, "fpr"))} | '
                     f'{fmt(summarize(runs, "roc_auc"))} | {fmt(summarize(runs, "pr_auc"))} | '
                     f'{fmt(summarize(runs, "precision_at_base_rate"))} | {fit:.0f} |')
    att = sorted({a for runs in res['models'].values() for a in runs[0].get('test_attacks', {})})
    if len(att) > 1:
        lines += ['', '## Test recall per attack (mean over seeds)', '',
                  '| Model | ' + ' | '.join(att) + ' |', '|---|' + '---|' * len(att)]
        for name, runs in res['models'].items():
            cells = [f'{np.mean([r["test_attacks"][a] for r in runs if a in r.get("test_attacks", {})]):.4f}'
                     if any(a in r.get('test_attacks', {}) for r in runs) else '–' for a in att]
            lines.append(f'| {name} | ' + ' | '.join(cells) + ' |')
    gen = {n: runs[0].get('generalization') for n, runs in res['models'].items()}
    if any(gen.values()):
        attacks = sorted({a for g in gen.values() if g for a in g})
        lines += ['', '## Attacks never trained on: share of flows flagged (mean over seeds)', '',
                  '| Model | ' + ' | '.join(attacks) + ' |', '|---|' + '---|' * len(attacks)]
        for name, runs in res['models'].items():
            cells = [f'{np.mean([r["generalization"][a] for r in runs]):.3f}' for a in attacks]
            lines.append(f'| {name} | ' + ' | '.join(cells) + ' |')
    lines += ['', '## Test windows: share of flows flagged (first seed)', '', '| Window | Label | Flows | ' +
              ' | '.join(res['models']) + ' |', '|---|---|---|' + '---|' * len(res['models'])]
    first = {n: {w['source']: w for w in runs[0]['test_windows']} for n, runs in res['models'].items()}
    for src in sorted(next(iter(first.values()))):
        w = next(iter(first.values()))[src]
        lines.append(f'| {src} | {"malicious" if w["label"] else "normal"} | {w["flows"]} | ' +
                     ' | '.join(f'{first[n][src]["flagged_frac"]:.3f}' for n in res['models']) + ' |')
    d = res['data']
    lines += ['', '## Data', ''] + [f'- **{p}**: {v["flows"]} flows ({v["malicious"]} malicious), {len(v["windows"])} windows'
                                    for p, v in d.items() if v]
    open(path, 'w').write('\n'.join(lines) + '\n')


if __name__ == '__main__':
    main()
