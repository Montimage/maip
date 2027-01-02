import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
from evaluation import binary_metrics, threshold_at_fpr, threshold_balanced  # noqa: E402


class ThresholdTest(unittest.TestCase):
    def test_overlap_respects_budget(self):
        rng = np.random.default_rng(0)
        y = np.r_[np.zeros(1000), np.ones(1000)]
        s = np.r_[rng.normal(0, 1, 1000), rng.normal(1.5, 1, 1000)]
        thr = threshold_at_fpr(y, s, 0.01)
        self.assertLessEqual(binary_metrics(y, s, thr)['fpr'], 0.01)
        self.assertGreater(binary_metrics(y, s, thr)['fpr'], 0.005)   # budget binds, use it all

    def test_separated_classes_keep_margin(self):
        y = np.r_[np.zeros(100), np.ones(100)]
        s = np.r_[np.linspace(0, 0.3, 100), np.linspace(0.7, 1, 100)]
        thr = threshold_at_fpr(y, s, 0.05)
        m = binary_metrics(y, s, thr)
        self.assertEqual(m['recall'], 1.0)
        self.assertEqual(m['fpr'], 0.0)
        self.assertAlmostEqual(thr, 0.5)

    def test_raise_stops_at_recall_loss(self):
        # negatives at 0..0.9, one attack at 0.5 among them, the rest at 0.95+
        y = np.r_[np.zeros(100), [1], np.ones(50)]
        s = np.r_[np.linspace(0, 0.9, 100), [0.5], np.linspace(0.95, 1, 50)]
        thr = threshold_at_fpr(y, s, 0.6)        # budget alone would catch the 0.5 attack
        m = binary_metrics(y, s, thr)
        self.assertEqual(m['recall'], 1.0)
        self.assertLessEqual(thr, 0.5)

    def test_no_negatives(self):
        self.assertEqual(threshold_at_fpr([1, 1], [0.2, 0.9]), 0.5)



class BalancedThresholdTest(unittest.TestCase):
    def test_survives_mislabelled_normals(self):
        # 20% of the flows labelled normal are attacks: a 1% budget would sit above every attack
        rng = np.random.default_rng(0)
        normal, attack = rng.uniform(0.1, 0.2, 800), rng.uniform(0.3, 0.4, 1200)
        s = np.r_[normal, attack]
        y = np.r_[np.zeros(800), np.ones(1200)]
        y[800:1000] = 0
        self.assertGreater(threshold_at_fpr(y, s, 0.01), 0.39)
        thr = threshold_balanced(y, s)
        self.assertGreater(thr, normal.max())
        self.assertGreater((attack >= thr).mean(), 0.95)     # against the true labels


if __name__ == '__main__':
    unittest.main()
