"""Per-job explanation folders (out_dir) of queued XAI jobs (numpy only, no TensorFlow)."""
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import worker  # noqa: E402
import xai  # noqa: E402


def fake_bundle(model_dir):
    b = xai.Bundle.__new__(xai.Bundle)      # no model / dataset loading
    b.name = 'm'
    b.out_dir = model_dir
    b.features = ['a', 'b']
    b.X_test = np.array([[0.1, 0.2], [0.3, 0.4]])
    b.malware = lambda Xs: np.full(len(np.atleast_2d(Xs)), 0.75)
    return b


def read(path):
    with open(path) as f:
        return json.load(f)


class WriteTest(unittest.TestCase):
    def setUp(self):
        self.model_dir = tempfile.mkdtemp()
        self.job_dir = os.path.join(tempfile.mkdtemp(), 'jobs', '12')   # created on demand
        self.b = fake_bundle(self.model_dir)

    def test_model_folder_only_without_out_dir(self):
        self.b.write('x.json', [1])
        self.assertEqual(read(os.path.join(self.model_dir, 'x.json')), [1])
        self.assertFalse(os.path.exists(self.job_dir))

    def test_both_folders_with_out_dir(self):
        self.b.write('x.json', {'k': 2}, self.job_dir)
        self.assertEqual(read(os.path.join(self.model_dir, 'x.json')), {'k': 2})
        self.assertEqual(read(os.path.join(self.job_dir, 'x.json')), {'k': 2})
        self.assertEqual(sorted(os.listdir(self.job_dir)), ['x.json'])   # no temporary file left

    def test_job_folder_only(self):
        self.b.write('x.json', 3, self.job_dir, model_dir=False)
        self.assertFalse(os.path.exists(os.path.join(self.model_dir, 'x.json')))
        self.assertEqual(read(os.path.join(self.job_dir, 'x.json')), 3)

    def test_lime_sample_writes_job_files(self):
        def fake_lime(b, x, n, out_dir=None):
            b.write('Malware_lime_values.json', [{'feature': 'a', 'value': float(x[0])}], out_dir)
        with mock.patch.object(xai, 'bundle', return_value=self.b), mock.patch.object(xai, '_lime', fake_lime):
            xai.lime_sample('m.h5', 1, 5, out_dir=self.job_dir)
        self.assertEqual(read(os.path.join(self.job_dir, 'Malware_lime_values.json'))[0]['value'], 0.3)
        self.assertEqual(read(os.path.join(self.job_dir, 'instance_probs.json')), {'normal': 0.25, 'malware': 0.75})
        # the model folder keeps the last flow's probabilities, not the sample's
        self.assertFalse(os.path.exists(os.path.join(self.model_dir, 'instance_probs.json')))

    def test_lime_sample_out_of_range(self):
        with mock.patch.object(xai, 'bundle', return_value=self.b):
            with self.assertRaises(ValueError):
                xai.lime_sample('m.h5', 2, 5, out_dir=self.job_dir)


class WorkerOpsTest(unittest.TestCase):
    def test_ops_pass_out_dir_and_list_files(self):
        job_dir = tempfile.mkdtemp()

        def fake_sample(model, sample_id, n_features, out_dir=None):
            with open(os.path.join(out_dir, 'Malware_lime_values.json'), 'w') as f:
                f.write('[]')
        with mock.patch.object(xai, 'lime_sample', side_effect=fake_sample) as m:
            result = worker.run('lime', {'model': 'm.h5', 'sample_id': '3', 'n_features': 4, 'out_dir': job_dir})
        m.assert_called_once_with('m.h5', 3, 4, out_dir=job_dir)
        self.assertEqual(result, {'files': ['Malware_lime_values.json']})

    def test_direct_runs_have_no_files(self):
        with mock.patch.object(xai, 'shap_global') as m:
            self.assertEqual(worker.run('shap', {'model': 'm.h5'}), {'files': []})
        m.assert_called_once_with('m.h5', 50, 50, 20, out_dir=None)


if __name__ == '__main__':
    unittest.main()
