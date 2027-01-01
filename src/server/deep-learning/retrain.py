"""Retrain on Train/Test_samples-style CSVs (see training.retrain).

Usage: python retrain.py <train.csv> <test.csv> <result_dir> <epochs> <unused> <batch_size> <unused>
(the two unused arguments are the old SAE epoch and batch size, still sent by the server)
"""
import sys

import training

if __name__ == '__main__':
    if len(sys.argv) != 8:
        sys.exit('Usage: python retrain.py <train.csv> <test.csv> <result_dir> <epochs> <unused> <batch_size> <unused>')
    train_csv, test_csv, result_dir, epochs, _, batch_size, _ = sys.argv[1:8]
    training.retrain(train_csv, test_csv, result_dir, {'epochs': int(epochs), 'batch_size': int(batch_size)})
