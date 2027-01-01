"""Compare models on a split made by build_dataset.py (features v2), several seeds each.

For every model and seed: train on `train`, pick the alert threshold on `val` for a 1% false-positive
budget, then report once on `test` (flow level and per capture window) and on `generalization`
(attacks never trained on). Results: $CIC_DIR/results/<experiment>/<features>/{results.json,report.md}

Features: `base` = the per-flow features (features.FEATURES); `context` (default) adds
features.CONTEXT_FEATURES computed over each capture; `context-dst` adds only the destination-side
ones (in CIC-IDS2017 every attack comes from one NAT address, so per-source counts are easier than
in a distributed attack). With context, every attack window is first
mixed with a normal window of the same part (times aligned), so context features see attack and
normal traffic together, as in a real capture, instead of a slice filtered to attacker and victim
(--no-mix turns this off). Normal traffic inside mixed captures counts as normal.

Alerts are also scored per capture window: a window alerts when one pair of hosts has more flagged
flows than twice the most seen for a pair in a normal validation window (at least 5).

Models: rf, et (extra trees), hgb (gradient boosting), mlp, dnn (wider MLP, batch norm, label
smoothing), sae_cnn (the app's architecture), sae_dense (its autoencoder branches with a dense head,
light regularisation), sae_pre (autoencoders pre-trained to reconstruct normal / attack traffic, then
a classifier on their codes and reconstruction errors).

Usage: evaluate.py [--experiment dos] [--features base|context|context-dst] [--no-mix] [--models rf,hgb,mlp]
                   [--seeds 5] [--max-fpr 0.01] [--fresh]
                   [--max-flows-per-window 5000] [--cap-scope all|attack] [--epochs 15] [--patience 3] [--batch 512]
(results of models not listed in --models are kept from an earlier run on the same data)
"""
import argparse, json, os, sys, time
import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
DL = os.path.abspath(os.path.join(HERE, '..', '..', 'deep-learning'))
sys.path.insert(0, DL)
import features as fv                     # noqa: E402
from evaluation import binary_metrics, per_source, threshold_at_fpr   # noqa: E402

CIC_DIR = os.path.expanduser(os.environ.get('CIC_DIR', '~/cicids2017'))
NN = {'epochs': 15, 'patience': 3, 'batch': 512}      # neural-net training budget (set from the command line)


def _read(split, name):
    return pd.read_csv(os.path.join(split['features_dir'], name + '.csv'))


def _capture(frames):
    """Flows of one capture made of one or more windows, times aligned to a common start, with context."""
    parts = []
    for df in frames:
        df = df.copy()
        t = df['t0'].min()
        df['t0'] -= t
        df['t1'] -= t
        parts.append(df)
    return fv.add_context(pd.concat(parts, ignore_index=True))


def feature_columns(features):
    """base: per-flow only; context: + all context features; context-dst: + only the context seen from
    the destination (no per-source or per-pair counts), as a distributed attack would look."""
    if features == 'base':
        return fv.FEATURES
    if features == 'context-dst':
        return fv.FEATURES + [c for c in fv.CONTEXT_FEATURES if c.startswith('ctx_dst_')]
    return fv.ALL_FEATURES


def load_frame(split, part, features='context', mix=True, max_flows=0, seed=0, cap_normal=True):
    """Flows of one part of a split as a DataFrame (keys, META, features, labels), or None."""
    names = split.get(part, [])
    if not names:
        return None
    normal_pool = [n for n in names if '-benign-' in n] or [n for n in split.get('test', []) if '-benign-' in n]
    frames, k = [], 0
    for n in names:
        df = _read(split, n)
        if features.startswith('context'):
            if mix and '-benign-' not in n and normal_pool:
                bg_name = normal_pool[k % len(normal_pool)]
                k += 1
                df = _capture([df, _read(split, bg_name)])
                df['source'] = f'{n}+{bg_name}'
            else:
                df = _capture([df])
        capped = cap_normal or '-benign-' not in n
        if capped and max_flows and len(df) > max_flows:   # cap per window (train/val): keeps floods from dominating
            df = df.sample(max_flows, random_state=seed)
        frames.append(df)
    return pd.concat(frames, ignore_index=True)


def load(split, part, features='context', mix=True, max_flows=0, seed=0, cap_normal=True):
    df = load_frame(split, part, features, mix, max_flows, seed, cap_normal)
    if df is None:
        return None
    cols = feature_columns(features)
    a, b = df['src'].astype(str).values.astype('U'), df['dst'].astype(str).values.astype('U')
    pair = np.where(a < b, np.char.add(np.char.add(a, '|'), b), np.char.add(np.char.add(b, '|'), a))
    return {'X': fv.clean(df, cols).values.astype(np.float32), 'y': df['malware'].values.astype(int),
            'source': df['source'].values, 'attack': df['attack'].values, 'pair': pair}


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


def keras_fit(build, train, val, seed, smoothing=0.0):
    import tensorflow as tf
    tf.keras.utils.set_random_seed(seed)
    pre = NNPreprocess().fit(train['X'])
    Xt, Xv = pre.transform(train['X']), pre.transform(val['X'])
    pos = train['y'].mean()
    model = build(Xt.shape[1])
    model.compile(optimizer=tf.keras.optimizers.Adam(1e-3),
                  loss=tf.keras.losses.BinaryCrossentropy(label_smoothing=smoothing))
    model.fit(Xt, train['y'], validation_data=(Xv, val['y']), epochs=NN['epochs'], batch_size=NN['batch'], verbose=0,
              class_weight={0: 0.5 / (1 - pos), 1: 0.5 / pos},
              callbacks=[tf.keras.callbacks.EarlyStopping(monitor='val_loss', patience=NN['patience'],
                                                          restore_best_weights=True)])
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


def build_dnn(d):
    import tensorflow as tf
    L = tf.keras.layers
    layers = [L.Input((d,))]
    for units in (256, 128, 64):
        layers += [L.Dense(units), L.BatchNormalization(), L.ReLU(), L.Dropout(0.1)]
    return tf.keras.Sequential(layers + [L.Dense(1, activation='sigmoid')])


def build_sae_dense(d):
    """The app's two autoencoder branches (lighter regularisation) with a dense head instead of the
    kernel-1 Conv1D + pooling stack, which only mixed neighbouring, unrelated features."""
    import tensorflow as tf
    L = tf.keras.layers

    def branch(name):
        i = L.Input((d,))
        x = i
        for units in (d, d, d):
            x = L.Dense(units, use_bias=False)(x)
            x = L.BatchNormalization()(x)
            x = L.LeakyReLU()(x)
            x = L.Dropout(0.1)(x)
        return tf.keras.Model(i, x, name=name)

    inp = L.Input((d,))
    x = L.Concatenate()([branch('ae_norm')(inp), branch('ae_mal')(inp)])
    for units in (128, 64):
        x = L.Dense(units, activation='relu')(x)
        x = L.Dropout(0.2)(x)
    return tf.keras.Model(inp, L.Dense(1, activation='sigmoid')(x))


def sae_pre_fit(train, val, seed, code=16):
    """A real stacked-autoencoder detector: one autoencoder learns to reconstruct normal flows, one
    attack flows; a classifier then reads both codes and both reconstruction errors (frozen
    autoencoders first, then a short end-to-end fine-tune at a lower learning rate)."""
    import tensorflow as tf
    L = tf.keras.layers
    tf.keras.utils.set_random_seed(seed)
    pre = NNPreprocess().fit(train['X'])
    Xt, Xv = pre.transform(train['X']), pre.transform(val['X'])
    yt, yv = train['y'], val['y']
    d = Xt.shape[1]
    epochs, batch = NN['epochs'], NN['batch']
    stop = lambda: [tf.keras.callbacks.EarlyStopping(monitor='val_loss', patience=NN['patience'], restore_best_weights=True)]

    def autoencoder(X, Xval, name):
        i = L.Input((d,))
        h = L.Dense(64, activation='relu')(i)
        h = L.Dense(code, activation='relu', name=f'{name}_code')(h)
        o = L.Dense(64, activation='relu')(h)
        o = L.Dense(d)(o)
        ae = tf.keras.Model(i, o, name=name)
        ae.compile(optimizer=tf.keras.optimizers.Adam(1e-3), loss='mse')
        ae.fit(X, X, validation_data=(Xval, Xval), epochs=epochs, batch_size=batch, verbose=0, callbacks=stop())
        return ae, tf.keras.Model(i, h)

    ae_n, enc_n = autoencoder(Xt[yt == 0], Xv[yv == 0], 'ae_norm')
    ae_m, enc_m = autoencoder(Xt[yt == 1], Xv[yv == 1], 'ae_mal')
    inp = L.Input((d,))
    err = lambda ae: L.Lambda(lambda t: tf.reduce_mean(tf.square(t[0] - t[1]), axis=1, keepdims=True))([inp, ae(inp)])
    x = L.Concatenate()([enc_n(inp), enc_m(inp), err(ae_n), err(ae_m)])
    x = L.Dense(64, activation='relu')(x)
    x = L.Dropout(0.2)(x)
    x = L.Dense(32, activation='relu')(x)
    model = tf.keras.Model(inp, L.Dense(1, activation='sigmoid')(x))
    pos = yt.mean()
    cw = {0: 0.5 / (1 - pos), 1: 0.5 / pos}
    for ae in (ae_n, ae_m):
        ae.trainable = False
    for lr, trainable in ((1e-3, False), (1e-4, True)):
        for ae in (ae_n, ae_m):
            ae.trainable = trainable
        model.compile(optimizer=tf.keras.optimizers.Adam(lr), loss='binary_crossentropy')
        model.fit(Xt, yt, validation_data=(Xv, yv), epochs=epochs if not trainable else 10, batch_size=batch,
                  verbose=0, class_weight=cw, callbacks=stop())
    return lambda X: model.predict(pre.transform(X), batch_size=4096, verbose=0).ravel()


def sk_fit(make, train, val, seed):
    m = make(seed)
    m.fit(train['X'], train['y'])
    return lambda X: m.predict_proba(X)[:, 1]


MODELS = {
    'rf': lambda tr, va, s: sk_fit(lambda seed: __import__('sklearn.ensemble', fromlist=['x']).RandomForestClassifier(
        n_estimators=300, min_samples_leaf=2, class_weight='balanced', n_jobs=2, random_state=seed), tr, va, s),
    'hgb': lambda tr, va, s: sk_fit(lambda seed: __import__('sklearn.ensemble', fromlist=['x']).HistGradientBoostingClassifier(
        max_iter=300, learning_rate=0.1, class_weight='balanced', early_stopping=False, random_state=seed), tr, va, s),
    'et': lambda tr, va, s: sk_fit(lambda seed: __import__('sklearn.ensemble', fromlist=['x']).ExtraTreesClassifier(
        n_estimators=300, min_samples_leaf=2, class_weight='balanced', n_jobs=2, random_state=seed), tr, va, s),
    'mlp': lambda tr, va, s: keras_fit(build_mlp, tr, va, s),
    'dnn': lambda tr, va, s: keras_fit(build_dnn, tr, va, s, smoothing=0.05),
    'sae_cnn': lambda tr, va, s: keras_fit(build_sae_cnn, tr, va, s),
    'sae_dense': lambda tr, va, s: keras_fit(build_sae_dense, tr, va, s, smoothing=0.05),
    'sae_pre': sae_pre_fit,
}


def _window_scores(d, scores, thr):
    """Per capture window: (label, most flagged flows between any one pair of hosts)."""
    df = pd.DataFrame({'source': d['source'], 'pair': d['pair'], 'y': d['y'], 'flag': np.asarray(scores) >= thr})
    per_pair = df.groupby(['source', 'pair'])['flag'].sum().groupby('source').max()
    label = df.groupby('source')['y'].max()
    return pd.DataFrame({'label': label, 'score': per_pair})


def window_alerts(val, vs, test, ts, thr):
    """Capture-level alerting: a window alerts when one pair of hosts has more flagged flows than twice
    the most seen for any pair in a normal validation window (at least 5). Unlike a share of all
    flows, this still fires for a small attack (a bot's few C2 flows) inside a busy capture."""
    v = _window_scores(val, vs, thr)
    wthr = max(5, 2 * int(v.loc[v['label'] == 0, 'score'].max() if (v['label'] == 0).any() else 0))
    t = _window_scores(test, ts, thr)
    return {'threshold': wthr, 'windows': len(t),
            'missed': sorted(t.index[(t['label'] == 1) & (t['score'] <= wthr)]),
            'false_alerts': sorted(t.index[(t['label'] == 0) & (t['score'] > wthr)])}


def summarize(runs, key, part='test'):
    vals = [r[part][key] for r in runs if r[part].get(key) is not None]
    return (float(np.mean(vals)), float(np.std(vals))) if vals else (None, None)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--experiment', default='dos')
    ap.add_argument('--features', default='context', choices=['base', 'context', 'context-dst'])
    ap.add_argument('--no-mix', action='store_true', help='context: keep attack windows unmixed')
    ap.add_argument('--models', default='rf,hgb,mlp')
    ap.add_argument('--seeds', type=int, default=5)
    ap.add_argument('--max-fpr', type=float, default=0.01)
    ap.add_argument('--fresh', action='store_true', help='drop earlier results instead of merging into them')
    ap.add_argument('--max-flows-per-window', type=int, default=5000,
                    help='sample at most this many flows per train/val window (0: all); test is never sampled')
    ap.add_argument('--cap-scope', default='all', choices=['all', 'attack'],
                    help='attack: cap only attack windows, keep every normal flow')
    ap.add_argument('--epochs', type=int, default=15)
    ap.add_argument('--patience', type=int, default=3)
    ap.add_argument('--batch', type=int, default=512)
    a = ap.parse_args()
    NN.update(epochs=a.epochs, patience=a.patience, batch=a.batch)

    split = json.load(open(os.path.join(CIC_DIR, 'splits', a.experiment + '.json')))
    cap = {'train': a.max_flows_per_window, 'val': a.max_flows_per_window}
    data = {p: load(split, p, a.features, not a.no_mix, cap.get(p, 0), cap_normal=a.cap_scope == 'all')
            for p in ('train', 'val', 'test', 'generalization')}
    for p, d in data.items():
        if d is not None:
            print(f'[data] {p}: {len(d["y"])} flows, {int(d["y"].sum())} malicious, {len(set(d["source"]))} windows')

    feature_set = a.features + ('-nomix' if a.features != 'base' and a.no_mix else '') + \
        ('-attackcap' if a.cap_scope == 'attack' else '')
    results = {'experiment': a.experiment, 'feature_set': feature_set, 'max_fpr': a.max_fpr,
               'settings': {'max_flows_per_window': a.max_flows_per_window, **NN,
                            **({'cap_scope': a.cap_scope} if a.cap_scope != 'all' else {})},
               'features': feature_columns(a.features),
               'feature_version': fv.FEATURE_VERSION, 'data': {p: None if d is None else {
                   'flows': int(len(d['y'])), 'malicious': int(d['y'].sum()), 'windows': sorted(set(d['source']))}
                   for p, d in data.items()}, 'models': {}}
    out = os.path.join(CIC_DIR, 'results', a.experiment, feature_set)
    prev_path = os.path.join(out, 'results.json')
    for name in a.models.split(','):
        runs = []
        for seed in range(a.seeds):
            t0 = time.time()
            predict = MODELS[name](data['train'], data['val'], seed)
            fit_s = time.time() - t0
            vs = predict(data['val']['X'])
            thr = threshold_at_fpr(data['val']['y'], vs, a.max_fpr)
            run = {'seed': seed, 'fit_seconds': round(fit_s, 1), 'threshold': thr,
                   'val': binary_metrics(data['val']['y'], vs, thr)}
            ts = predict(data['test']['X'])
            run['window_alerts'] = window_alerts(data['val'], vs, data['test'], ts, thr)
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
        if all(prev.get(k) == results.get(k) for k in ('max_fpr', 'features', 'feature_version', 'data', 'settings')):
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
    lines = [f'# {res["experiment"]} ({res.get("feature_set", "base")} features): test results '
             f'(threshold for ≤{res["max_fpr"]:.0%} FPR on validation)', '',
             '| Model | Seeds | Recall | FPR | ROC-AUC | PR-AUC | Precision @1% attacks | Windows missed / false alerts | Fit (s) |',
             '|---|---|---|---|---|---|---|---|---|']

    def windows(runs):
        w = [r['window_alerts'] for r in runs if 'window_alerts' in r]
        if not w:
            return '–'
        return (f'{np.mean([len(x["missed"]) for x in w]):.1f} / {np.mean([len(x["false_alerts"]) for x in w]):.1f}'
                f' (of {w[0]["windows"]})')
    for name, runs in res['models'].items():
        fit = np.mean([r['fit_seconds'] for r in runs])
        lines.append(f'| {name} | {len(runs)} | {fmt(summarize(runs, "recall"))} | {fmt(summarize(runs, "fpr"))} | '
                     f'{fmt(summarize(runs, "roc_auc"))} | {fmt(summarize(runs, "pr_auc"))} | '
                     f'{fmt(summarize(runs, "precision_at_base_rate"))} | {windows(runs)} | {fit:.0f} |')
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
