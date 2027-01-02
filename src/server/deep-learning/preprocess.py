"""Input scaling for the neural networks, saved as plain numbers in model.json (no pickles).

Volume and rate features are heavy-tailed (a flood flow has millions of bytes, a normal one a few
hundred), so those columns go through log1p before min-max scaling; fractions stay as they are.
Values beyond the training range are clipped to [0, 1.5] so an unusual flow can't blow up inputs.
"""
import numpy as np


class Preprocessor:
    def __init__(self, log_mask=None, lo=None, hi=None):
        self.log_mask = None if log_mask is None else np.asarray(log_mask, dtype=bool)
        self.lo = None if lo is None else np.asarray(lo, dtype=np.float64)
        self.hi = None if hi is None else np.asarray(hi, dtype=np.float64)

    def fit(self, X):
        X = np.asarray(X, dtype=np.float64)
        self.log_mask = (X.min(axis=0) >= 0) & (X.max(axis=0) > 1)
        Z = self._log(X)
        self.lo, self.hi = Z.min(axis=0), Z.max(axis=0)
        return self

    def _log(self, X):
        Z = np.array(X, dtype=np.float64, copy=True)
        Z[:, self.log_mask] = np.log1p(np.clip(Z[:, self.log_mask], 0, None))
        return Z

    def transform(self, X):
        span = np.where(self.hi > self.lo, self.hi - self.lo, 1.0)
        return np.clip((self._log(X) - self.lo) / span, 0.0, 1.5).astype(np.float32)

    def fit_transform(self, X):
        return self.fit(X).transform(X)

    def to_dict(self):
        return {'log_mask': self.log_mask.tolist(), 'lo': self.lo.tolist(), 'hi': self.hi.tolist()}

    @classmethod
    def from_dict(cls, d):
        return cls(d['log_mask'], d['lo'], d['hi'])
