import glob
import os
import pickle
import sys
import numpy as np
import pandas as pd
from sklearn.preprocessing import MinMaxScaler
from tensorflow.keras.models import load_model
from event_to_feature import eventsToFeatures

sys.path.append(sys.path[0] + '/..')

DEEP_LEARNING_DIR = os.path.dirname(os.path.abspath(__file__))
KEY_COLUMNS = ['ip.session_id', 'meta.direction']
LABEL_COLUMN = 'malware'


def load_model_inputs(model_path):
    """Return (feature_names, scaler) used when the model was trained.

    Feature names come from the model's Train_samples.csv (training order).
    The scaler is the one saved at training time, or refit on the training
    samples if it is missing. Returns (None, None) if there is no training data.
    """
    model_id = os.path.basename(model_path)
    if model_id.endswith('.h5'):
        model_id = model_id[:-3]
    training_dir = os.path.join(DEEP_LEARNING_DIR, 'trainings', model_id)
    train_samples = os.path.join(training_dir, 'datasets', 'Train_samples.csv')
    if not os.path.isfile(train_samples):
        return None, None

    columns = pd.read_csv(train_samples, nrows=0).columns
    feature_names = [c for c in columns if c not in KEY_COLUMNS + [LABEL_COLUMN]]

    scaler_files = sorted(glob.glob(os.path.join(training_dir, 'results', 'scaler_*.pkl')))
    if scaler_files:
        with open(scaler_files[-1], 'rb') as f:
            scaler = pickle.load(f)
        print(f"Loaded scaler {os.path.basename(scaler_files[-1])}")
    else:
        print("No saved scaler found, refitting it on the training samples")
        train_data = pd.read_csv(train_samples)
        scaler = MinMaxScaler().fit(np.asarray(train_data[feature_names], np.float32))
    return feature_names, scaler


def predict(csv_path, model_path, result_path):
    ips, features = eventsToFeatures(csv_path)
    if len(ips) == 0:
        print('There is no ip traffic to predict')
        return
    # Keep only flows that have both an ip and features, in a single frame so rows stay aligned
    flows = pd.merge(ips[KEY_COLUMNS + ['ip']], features, how='inner', on=KEY_COLUMNS)

    print("Going to test the prediction")
    model = load_model(model_path)
    print("Model has been loaded")
    expected_features = model.input_shape[1]

    feature_names, scaler = load_model_inputs(model_path)
    if feature_names is None:
        # No training data for this model: only safe if the extracted features match exactly
        feature_names = [c for c in features.columns if c not in KEY_COLUMNS]
        if len(feature_names) != expected_features:
            raise ValueError(
                f"Model expects {expected_features} features but {len(feature_names)} were extracted, "
                f"and no training data was found to select the right ones")
        print("Warning: no training data found for this model, predicting on unscaled features")
    else:
        missing = [c for c in feature_names if c not in flows.columns]
        if missing:
            raise ValueError(f"Extracted features are missing columns used to train the model: {missing}")
        if len(feature_names) != expected_features:
            raise ValueError(
                f"Model expects {expected_features} features but its training data has {len(feature_names)}")

    raw_features = flows[feature_names]
    model_input = np.asarray(raw_features, np.float32)
    if scaler is not None:
        model_input = scaler.transform(model_input)

    y_pred = model.predict(model_input)
    y_pred = np.round(y_pred).reshape(-1)

    if not os.path.exists(result_path):
        os.makedirs(result_path)
    dataFrame = pd.concat([flows[KEY_COLUMNS + ['ip']], raw_features], axis=1)
    dataFrame[LABEL_COLUMN] = y_pred
    print("Total flows: "+ str(len(dataFrame.index)))

    header = list(dataFrame.columns)
    dataFrame.columns = range(len(header))
    last_column_index = len(header) - 1

    dataFrame.to_csv(f"{result_path}/predictions.csv", index=False, header=header)

    attackDF = dataFrame[dataFrame[last_column_index] > 0]
    print("Number of attacks: " + str(len(attackDF.index)))
    attackDF.to_csv(f"{result_path}/attacks.csv", index=False, header=header)

    normalDF = dataFrame[dataFrame[last_column_index] == 0]
    print("Number of normals: " + str(len(normalDF.index)))
    normalDF.to_csv(f"{result_path}/normals.csv", index=False, header=header)

    statsArray =np.array([[len(normalDF.index), len(attackDF.index), len(dataFrame.index)]])
    pd.DataFrame(statsArray).to_csv(f"{result_path}/stats.csv", index=False)

if __name__ == "__main__":
    import sys
    if len(sys.argv) != 4:
        print('Invalid inputs')
    else:
        csv_path = sys.argv[1]
        model_path = sys.argv[2]
        result_path = sys.argv[3]
        predict(csv_path, model_path, result_path)