"""The detection model (SAE-dense), its training, and the saved bundle: model.h5 + model.json.

SAE-dense keeps the two autoencoder branches of the original SAE-CNN (one meant for normal, one
for malicious traffic) and replaces its kernel-1 Conv1D + pooling stack, which only mixed
neighbouring, unrelated features, with a dense head; regularisation is lighter and training stops
on validation loss. On CIC-IDS2017 it matched or beat the SAE-CNN on every attack family and
trained 4-15x faster (scripts/cicids2017).

Scores are calibrated so that 0.5 is the alert threshold chosen on validation data: everything
that reads predictions with a 0.5 cut-off (reports, comparisons) then uses the right threshold.
"""
import json
import os
from collections import OrderedDict

import numpy as np

import features as fv
from preprocess import Preprocessor

ARCHITECTURE = 'sae_dense'
DEFAULTS = {'epochs': 15, 'batch_size': 256, 'patience': 3, 'learning_rate': 1e-3, 'seed': 0}


def build(d):
    import tensorflow as tf
    L = tf.keras.layers

    def branch(name):
        i = L.Input((d,))
        x = i
        for _ in range(3):
            x = L.Dense(d, use_bias=False)(x)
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


def calibrate(p, threshold):
    """Shift scores in logit space so `threshold` maps to 0.5 (order unchanged)."""
    eps = 1e-7
    p = np.clip(np.asarray(p, dtype=np.float64).ravel(), eps, 1 - eps)
    t = float(np.clip(threshold, eps, 1 - eps))
    z = np.log(p / (1 - p)) - np.log(t / (1 - t))
    return 1.0 / (1.0 + np.exp(-z))


class Detector:
    """A trained model with its preprocessing, feature list and threshold."""

    def __init__(self, model, pre, meta):
        self.model, self.pre, self.meta = model, pre, meta

    @property
    def features(self):
        return self.meta['features']

    def raw_scores_scaled(self, Xs):
        return self.model.predict(np.asarray(Xs, dtype=np.float32), batch_size=4096, verbose=0).ravel()

    def scores_scaled(self, Xs):
        """Calibrated P(malicious) for already-scaled inputs (what explainers perturb)."""
        return calibrate(self.raw_scores_scaled(Xs), self.meta['threshold'])

    def scores(self, X):
        """Calibrated P(malicious) for raw feature rows ordered as self.features."""
        return self.scores_scaled(self.pre.transform(X))

    def matrix(self, df):
        """Feature matrix in the model's column order (missing columns as 0, inf/NaN as 0)."""
        return fv.clean(df, self.features).values

    def save(self, out_dir):
        os.makedirs(out_dir, exist_ok=True)
        self.model.save(os.path.join(out_dir, 'model.h5'))
        with open(os.path.join(out_dir, 'model.json'), 'w') as f:
            json.dump({**self.meta, 'preprocess': self.pre.to_dict()}, f, indent=1)

    @classmethod
    def load(cls, model_path, meta_path):
        import tensorflow as tf
        with open(meta_path) as f:
            meta = json.load(f)
        model = tf.keras.models.load_model(model_path, compile=False)
        return cls(model, Preprocessor.from_dict(meta.pop('preprocess')), meta)


_CACHE = OrderedDict()      # (model file, meta file) -> (mtimes, Detector), for the long-running worker
CACHE_SIZE = 4


def load(model_id, cache=True):
    """The Detector for a model id of the app (models/<id>.h5 + its model.json). Kept in memory
    (a few models, least recently used first out) until its files change."""
    import paths
    meta = os.path.join(paths.results_dir(model_id), 'model.json')
    if not os.path.isfile(meta):
        raise FileNotFoundError(f'{meta} is missing: the model was not trained by this version of MAIP')
    key = (paths.model_file(model_id), meta)
    stamp = tuple(os.path.getmtime(f) for f in key)
    hit = _CACHE.get(key) if cache else None
    if hit and hit[0] == stamp:
        _CACHE.move_to_end(key)
        return hit[1]
    detector = Detector.load(*key)
    if cache:
        _CACHE[key] = (stamp, detector)
        while len(_CACHE) > CACHE_SIZE:
            _CACHE.popitem(last=False)
    return detector


def train(X_train, y_train, X_val, y_val, feature_names, feature_set, max_fpr=0.01, threshold_rule='fpr',
          **params):
    """Fit SAE-dense with class weights and early stopping, pick the alert threshold on validation
    data, return a Detector. threshold_rule 'fpr': false-positive budget (evaluation.threshold_at_fpr);
    'balanced': best recall - false-positive rate, for training sets poisoned on purpose."""
    import tensorflow as tf
    from evaluation import threshold_at_fpr, threshold_balanced
    p = {**DEFAULTS, **{k: v for k, v in params.items() if v is not None}}
    tf.keras.utils.set_random_seed(int(p['seed']))
    pre = Preprocessor().fit(X_train)
    Xt, Xv = pre.transform(X_train), pre.transform(X_val)
    y_train, y_val = np.asarray(y_train, dtype=np.float32), np.asarray(y_val, dtype=np.float32)
    pos = float(y_train.mean())
    if not 0 < pos < 1:
        raise ValueError('training data needs both normal and malicious flows')
    model = build(Xt.shape[1])
    model.compile(optimizer=tf.keras.optimizers.Adam(float(p['learning_rate'])),
                  loss=tf.keras.losses.BinaryCrossentropy(label_smoothing=0.05))
    has_val = 0 < y_val.mean() < 1
    history = model.fit(
        Xt, y_train, epochs=int(p['epochs']), batch_size=int(p['batch_size']), verbose=2,
        validation_data=(Xv, y_val) if len(y_val) else None,
        class_weight={0: 0.5 / (1 - pos), 1: 0.5 / pos},
        callbacks=[tf.keras.callbacks.EarlyStopping(monitor='val_loss' if len(y_val) else 'loss',
                                                    patience=int(p['patience']), restore_best_weights=True)])
    raw_val = model.predict(Xv, batch_size=4096, verbose=0).ravel() if len(y_val) else np.array([])
    if not has_val:
        threshold = 0.5
    elif threshold_rule == 'balanced':
        threshold = threshold_balanced(y_val, raw_val)
    else:
        threshold = threshold_at_fpr(y_val, raw_val, max_fpr)
    meta = {'architecture': ARCHITECTURE, 'feature_version': fv.FEATURE_VERSION, 'feature_set': feature_set,
            'features': list(feature_names), 'threshold': float(threshold), 'threshold_rule': threshold_rule,
            'max_fpr': max_fpr if threshold_rule == 'fpr' else None,
            'threshold_source': 'validation' if has_val else 'default (validation lacked one class)',
            'epochs_run': len(history.history['loss']), 'params': p}
    return Detector(model, pre, meta)
