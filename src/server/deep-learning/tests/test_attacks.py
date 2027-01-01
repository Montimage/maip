"""Poisoning attacks, and CTGAN generation when ctgan is installed."""
import importlib.util
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import attacks  # noqa: E402
import paths  # noqa: E402


class AttacksTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)
        for name in ('TRAININGS_DIR', 'ATTACKS_DIR'):
            p = mock.patch.object(paths, name, os.path.join(self.dir, name.lower()))
            p.start()
            self.addCleanup(p.stop)
        rng = np.random.default_rng(0)
        n = 200
        self.train = pd.DataFrame({
            'ip.session_id': range(n), 'meta.direction': 0,
            'pkts': rng.integers(1, 100, n), 'bytes': rng.random(n) * 1e4, 'syn_only': rng.integers(0, 2, n),
            'malware': [0] * (n // 2) + [1] * (n // 2),
        })
        ds = paths.ensure(os.path.join(paths.TRAININGS_DIR, 'm', 'datasets'))
        self.train.to_csv(os.path.join(ds, 'Train_samples.csv'), index=False)

    def test_rsl_keeps_label_counts(self):
        out = pd.read_csv(attacks.poison('m.h5', 'rsl', 20))
        self.assertEqual(out['malware'].sum(), self.train['malware'].sum())

    def test_tlf_flips_to_target(self):
        out = pd.read_csv(attacks.poison('m.h5', 'tlf', 10, 0))
        self.assertEqual(out['malware'].sum(), 100 - 20)

    def test_ctgan_needs_dataset(self):
        with self.assertRaises(ValueError):
            attacks.poison('m.h5', 'ctgan', 10)

    @unittest.skipUnless(importlib.util.find_spec('ctgan'), 'ctgan not installed')
    def test_ctgan_generate_then_poison(self):
        info = attacks.ctgan_generate('m.h5', n_samples=30, epochs=1)
        fake = pd.read_csv(info['path'])
        self.assertEqual(list(fake.columns), list(self.train.columns))
        self.assertEqual(len(fake), 30)
        self.assertTrue((fake['malware'] == 0).all())               # malicious look-alikes labelled normal
        self.assertTrue(fake['pkts'].between(1, 99).all())
        out = pd.read_csv(attacks.poison('m.h5', 'ctgan', 10))
        self.assertEqual(len(out), 200 + 20)


if __name__ == '__main__':
    unittest.main()
