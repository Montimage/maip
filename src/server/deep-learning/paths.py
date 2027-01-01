"""Where models and their files live, relative to this directory (not to the working directory).

models/<id>.h5                      the model the app lists and loads
trainings/<id>/build-config.json    what the Build page asked for (written by the server)
trainings/<id>/datasets/            Train_samples.csv, Test_samples.csv
trainings/<id>/results/             model.h5, model.json, stats.csv, confusion matrix, predictions...
trainings/<id>/                     the same result files directly, for retrained models
xai/<id>/  attacks/<id>/            explanations, poisoned datasets
"""
import os

DL_DIR = os.path.dirname(os.path.abspath(__file__))
MODELS_DIR = os.path.join(DL_DIR, 'models')
TRAININGS_DIR = os.path.join(DL_DIR, 'trainings')
XAI_DIR = os.path.join(DL_DIR, 'xai')
ATTACKS_DIR = os.path.join(DL_DIR, 'attacks')


def model_name(model_id):
    """'build-123.h5' -> 'build-123'."""
    return os.path.splitext(os.path.basename(str(model_id)))[0]


def model_file(model_id):
    name = model_name(model_id)
    for candidate in (os.path.join(MODELS_DIR, name + '.h5'), os.path.join(MODELS_DIR, name),
                      os.path.join(TRAININGS_DIR, name, 'results', 'model.h5'),
                      os.path.join(TRAININGS_DIR, name, 'model.h5')):
        if os.path.isfile(candidate):
            return candidate
    raise FileNotFoundError(f'no model file for {model_id!r}')


def training_dir(model_id):
    return os.path.join(TRAININGS_DIR, model_name(model_id))


def results_dir(model_id):
    """results/ for built models, the training folder itself for retrained ones."""
    t = training_dir(model_id)
    return os.path.join(t, 'results') if os.path.isdir(os.path.join(t, 'results')) else t


def datasets_dir(model_id):
    """datasets/ for built models; retrained models keep their samples next to the results."""
    t = training_dir(model_id)
    return os.path.join(t, 'datasets') if os.path.isdir(os.path.join(t, 'datasets')) else t


def ensure(path):
    os.makedirs(path, exist_ok=True)
    return path
