"""Model-building helpers that need only numpy and pandas (CI has no TensorFlow)."""
import os
import sys
import unittest

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
from models import calibrate  # noqa: E402
from preprocess import Preprocessor  # noqa: E402
import training  # noqa: E402


class PreprocessorTest(unittest.TestCase):
    def setUp(self):
        rng = np.random.default_rng(0)
        self.X = np.c_[rng.exponential(1e5, 200), rng.uniform(0, 1, 200), np.full(200, 3.0)]

    def test_scales_to_unit_range(self):
        Z = Preprocessor().fit_transform(self.X)
        self.assertAlmostEqual(float(Z[:, :2].min()), 0.0, places=5)
        self.assertAlmostEqual(float(Z[:, :2].max()), 1.0, places=5)
        self.assertTrue(np.all(Z[:, 2] == 0))          # constant column: no division by zero

    def test_log_only_heavy_columns(self):
        pre = Preprocessor().fit(self.X)
        self.assertEqual(pre.log_mask.tolist(), [True, False, True])

    def test_clips_out_of_range(self):
        pre = Preprocessor().fit(self.X)
        Z = pre.transform(np.array([[1e12, -5.0, 3.0]]))
        self.assertEqual(Z[0, 0], 1.5)
        self.assertEqual(Z[0, 1], 0.0)

    def test_round_trip(self):
        pre = Preprocessor().fit(self.X)
        again = Preprocessor.from_dict(pre.to_dict())
        np.testing.assert_array_equal(pre.transform(self.X), again.transform(self.X))


class CalibrateTest(unittest.TestCase):
    def test_threshold_maps_to_half(self):
        self.assertAlmostEqual(float(calibrate([0.9], 0.9)[0]), 0.5)
        self.assertAlmostEqual(float(calibrate([0.02], 0.02)[0]), 0.5)

    def test_keeps_order_and_decision(self):
        p = np.linspace(0.01, 0.99, 50)
        c = calibrate(p, 0.7)
        self.assertTrue(np.all(np.diff(c) > 0))
        np.testing.assert_array_equal(c >= 0.5, p >= 0.7 - 1e-12)


def report(name, label, n):
    return pd.DataFrame({'t0': np.arange(n, dtype=float), 'x': np.arange(n), training.LABEL: label,
                         'report': name})


class SplitTest(unittest.TestCase):
    def test_whole_reports_when_enough(self):
        reports = [report(f'n{i}', 0, 100) for i in range(3)] + [report(f'a{i}', 1, 100) for i in range(3)]
        train, val, test = training.split(reports, 0.7)
        self.assertFalse(set(test['report']) & set(train['report']))
        self.assertEqual(set(val['report']), set(train['report']))
        self.assertEqual(set(test[training.LABEL]), {0, 1})
        self.assertEqual(len(train) + len(val) + len(test), 600)

    def test_time_split_with_one_report_per_class(self):
        train, val, test = training.split([report('n', 0, 100), report('a', 1, 100)], 0.7)
        self.assertEqual((len(train), len(val), len(test)), (112, 28, 60))
        for name in ('n', 'a'):               # test is the end of each capture, val just before it
            tr, va, te = (d[d['report'] == name]['t0'] for d in (train, val, test))
            self.assertLess(tr.max(), va.min())
            self.assertLess(va.max(), te.min())

    def test_needs_both_classes(self):
        with self.assertRaises(ValueError):
            training.split([report('n', 0, 10)], 0.7)

    def test_parameters_accept_old_names(self):
        p = training.parameters({'nb_epoch_cnn': 4, 'batch_size_cnn': 64})
        self.assertEqual((p['epochs'], p['batch_size'], p['feature_set']), (4, 64, 'context'))


if __name__ == '__main__':
    unittest.main()
