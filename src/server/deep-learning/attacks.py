"""Data-poisoning attacks on a model's training set (Attacks page), to test resilience by retraining.

  rsl   random swapping of labels: swap the labels of random pairs of flows
  tlf   target label flipping: set random flows of the other class to `targetClass`
  ctgan add synthetic flows from attacks/<model>/ctgan_samples.csv (made by ctgan_generate): flows that
        look like one class, labelled as the other (GAN-driven poisoning)

Writes attacks/<model>/<type>_poisoned_dataset.csv with the columns of Train_samples.csv.
"""
import os
from collections import Counter

import numpy as np
import pandas as pd

import paths

LABEL = 'malware'


def ctgan_generate(model_id, n_samples=None, epochs=100, source_class=1, seed=0):
    """Fit a CTGAN on the training flows of `source_class` and write attacks/<model>/ctgan_samples.csv:
    n_samples synthetic flows (default: as many as the training set) that look like that class but
    carry the other label, e.g. malicious-looking flows labelled normal. Slow on CPU: minutes for a few
    thousand flows and 100 epochs."""
    from ctgan import CTGAN
    import features as fv
    name = paths.model_name(model_id)
    train = pd.read_csv(os.path.join(paths.datasets_dir(model_id), 'Train_samples.csv'))
    source_class = int(source_class)
    feats = [c for c in train.columns if c not in fv.KEYS + [LABEL]]
    real = train.loc[train[LABEL] == source_class, feats].reset_index(drop=True)
    if len(real) < 50:
        raise ValueError(f'only {len(real)} training flows of class {source_class}: too few to fit a CTGAN')
    discrete = [c for c in feats if set(real[c].dropna().unique()) <= {0, 1}]
    np.random.seed(seed)
    import torch
    torch.manual_seed(seed)
    model = CTGAN(epochs=int(epochs), batch_size=500, verbose=True)
    model.fit(real, discrete_columns=discrete)
    n = int(n_samples) if n_samples else len(train)
    fake = model.sample(n)[feats]
    fake = fake.clip(lower=real.min(), upper=real.max(), axis=1)      # stay in the real value ranges
    out = pd.DataFrame({k: -1 for k in fv.KEYS}, index=fake.index)    # not real flows: no session
    out = pd.concat([out, fake], axis=1)
    out[LABEL] = 1 - source_class
    path = os.path.join(paths.ensure(os.path.join(paths.ATTACKS_DIR, name)), 'ctgan_samples.csv')
    out[train.columns].to_csv(path, index=False)
    print(f'{n} synthetic flows like class {source_class}, labelled {1 - source_class}: {path}')
    return {'path': path, 'samples': n, 'source_class': source_class, 'epochs': int(epochs)}


def poison(model_id, attack, rate, target_class=None, seed=None):
    name = paths.model_name(model_id)
    train = pd.read_csv(os.path.join(paths.datasets_dir(model_id), 'Train_samples.csv'))
    rate = float(rate)
    if not 0 <= rate <= 100:
        raise ValueError('poisoning rate must be a percentage between 0 and 100')
    n = int(len(train) * rate / 100)
    rng = np.random.default_rng(seed)
    out = train.copy()
    y = out[LABEL].values.copy()

    if attack == 'rsl':
        a, b = rng.integers(0, len(y), n), rng.integers(0, len(y), n)
        for i, j in zip(a, b):
            y[i], y[j] = y[j], y[i]
    elif attack == 'tlf':
        target = int(target_class)
        candidates = np.flatnonzero(y != target)
        if n > len(candidates):
            print(f'Only {len(candidates)} flows are not of class {target}: flipping all of them')
        y[rng.choice(candidates, min(n, len(candidates)), replace=False)] = target
    elif attack == 'ctgan':
        synthetic = os.path.join(paths.ATTACKS_DIR, name, 'ctgan_samples.csv')
        if not os.path.isfile(synthetic):
            raise ValueError('The CTGAN dataset does not exist. Please create it first')
        extra = pd.read_csv(synthetic).reindex(columns=train.columns, fill_value=0)
        extra = extra.sample(min(n, len(extra)), random_state=int(rng.integers(1 << 31)))
        out = pd.concat([out, extra], ignore_index=True)
        y = out[LABEL].values
    else:
        raise ValueError('attack type must be one of ctgan, rsl, tlf')

    out[LABEL] = y
    print('Label counts before:', dict(Counter(train[LABEL])), 'after:', dict(Counter(out[LABEL])))
    path = os.path.join(paths.ensure(os.path.join(paths.ATTACKS_DIR, name)), f'{attack}_poisoned_dataset.csv')
    out.to_csv(path, index=False)
    print(path)
    return path

