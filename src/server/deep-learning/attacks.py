"""Data-poisoning attacks on a model's training set (Attacks page), to test resilience by retraining.

  rsl   random swapping of labels: swap the labels of random pairs of flows
  tlf   target label flipping: set random flows of the other class to `targetClass`
  ctgan add synthetic flows from attacks/<model>/ctgan_samples.csv (must exist, same columns)

Writes attacks/<model>/<type>_poisoned_dataset.csv with the columns of Train_samples.csv.
Usage: python attacks.py <modelId> <ctgan|rsl|tlf> <poisoningRate: percent> <targetClass>
"""
import os
import sys
from collections import Counter

import numpy as np
import pandas as pd

import paths

LABEL = 'malware'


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


if __name__ == '__main__':
    if len(sys.argv) != 5:
        sys.exit('Usage: python attacks.py <modelId> <ctgan|rsl|tlf> <poisoningRate> <targetClass>')
    poison(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4] or None)
