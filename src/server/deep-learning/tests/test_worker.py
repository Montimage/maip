"""Worker dispatch and the flow lookup of per-flow explanations (numpy/pandas only)."""
import os
import sys
import tempfile
import unittest

import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import worker  # noqa: E402
import xai  # noqa: E402


class DispatchTest(unittest.TestCase):
    def test_ping(self):
        self.assertEqual(worker.run('ping', {})['pid'], os.getpid())

    def test_unknown_op(self):
        with self.assertRaises(ValueError):
            worker.run('rm_rf', {})

    def test_ops_cover_the_server(self):
        # operations used by deep-learning/*.js and queue/workers.js
        for op in ('features', 'predict', 'build', 'retrain', 'shap', 'lime', 'shap_instance',
                   'lime_instance', 'shap_flow', 'lime_flow', 'poison', 'ctgan_generate'):
            self.assertIn(op, worker.OPS)


class FlowInstanceTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        pd.DataFrame({
            'ip.session_id': [7, 7, 9], 'meta.direction': [0, 1, 0],
            'ip': ["['10.0.0.1', '10.0.0.2']"] * 3,          # a comma inside a quoted field
            'pkts': [3, 4, 5], 'bytes': [100.0, None, 300.0],
            'malware_prob': [0.9, 0.8, 0.1], 'malware': [1, 1, 0],
        }).to_csv(os.path.join(self.dir, 'predictions.csv'), index=False)

    def test_first_flow_of_session(self):
        self.assertEqual(xai.flow_instance(self.dir, '7'), {'pkts': 3.0, 'bytes': 100.0})

    def test_direction_and_missing_values(self):
        self.assertEqual(xai.flow_instance(self.dir, 7, direction=1), {'pkts': 4.0, 'bytes': 0.0})

    def test_attacks_file_first(self):
        pd.read_csv(os.path.join(self.dir, 'predictions.csv')).iloc[[1]].to_csv(
            os.path.join(self.dir, 'attacks.csv'), index=False)
        self.assertEqual(xai.flow_instance(self.dir, 7)['pkts'], 4.0)

    def test_unknown_flow(self):
        with self.assertRaises(ValueError):
            xai.flow_instance(self.dir, 42)


if __name__ == '__main__':
    unittest.main()
