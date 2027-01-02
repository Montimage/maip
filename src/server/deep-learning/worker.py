"""Long-running Python worker for the server (services/pythonWorker.js).

TensorFlow takes 8-15 s to import and models a few seconds to load: the server keeps this process
alive and sends it jobs instead of starting Python for each one. Loaded models and explainer data
stay in memory (models.load, xai.bundle) until their files change.

Protocol: one JSON request per line on stdin, {"id": ..., "op": ..., "args": {...}}; one JSON reply
per line on file descriptor 3, {"id": ..., "ok": true, "result": ...} or {"id": ..., "ok": false,
"error": "...", "trace": "..."}. Jobs run one at a time. Everything the job prints (Keras progress,
warnings) goes to stdout/stderr, which the server writes to the job's log.

Manual run, without the server:  python worker.py <op> '<json args>'
"""
import json
import os
import sys
import time
import traceback

os.environ.setdefault('TF_CPP_MIN_LOG_LEVEL', '2')
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import features as fv  # noqa: E402


def op_features(report_csv, out_csv, is_malware=None, feature_set=fv.DEFAULT_FEATURE_SET):
    """Flow features of a report for the Features page: flow keys, features, and `malware` when the
    user labelled the capture."""
    _, table = fv.extract_set(report_csv, feature_set)
    if is_malware is not None:
        table['malware'] = int(bool(is_malware))
    table.to_csv(out_csv, index=False)
    print(f'Extracted {len(table)} flows from {report_csv}')
    return {'flows': len(table), 'csv': out_csv}


def op_predict(csv_path, model, result_path):
    import prediction
    flows = prediction.predict(csv_path, model, result_path)
    attacks = int(flows['malware'].sum()) if len(flows) else 0
    return {'total': len(flows), 'attacks': attacks, 'normal': len(flows) - attacks}


def op_build(build_id, config_path):
    import training
    training.build(build_id, config_path)
    return _metrics(os.path.join(training.paths.training_dir(build_id), 'results'))


def op_retrain(train_csv, test_csv, out_dir, training_parameters=None):
    import training
    training.retrain(train_csv, test_csv, out_dir, training_parameters)
    return _metrics(out_dir)


def _metrics(out_dir):
    path = os.path.join(out_dir, 'metrics.json')
    if os.path.isfile(path):
        with open(path) as f:
            return json.load(f)
    return None


def _xai_result(out_dir):
    """Files an explanation wrote to its job folder (none for direct runs, which only write xai/<model>/)."""
    if not out_dir or not os.path.isdir(out_dir):
        return {'files': []}
    return {'files': sorted(f for f in os.listdir(out_dir) if not f.startswith('.'))}


def op_shap(model, n_background=50, n_explained=50, max_display=20, out_dir=None):
    import xai
    xai.shap_global(model, int(n_background), int(n_explained), int(max_display), out_dir=out_dir)
    return _xai_result(out_dir)


def op_lime(model, sample_id, n_features=10, out_dir=None):
    import xai
    xai.lime_sample(model, int(sample_id), int(n_features), out_dir=out_dir)
    return _xai_result(out_dir)


def op_shap_instance(model, instance, n_features=20, out_dir=None):
    import xai
    xai.shap_instance(model, instance, int(n_features), out_dir=out_dir)
    return _xai_result(out_dir)


def op_lime_instance(model, instance, n_features=10, out_dir=None):
    import xai
    xai.lime_instance(model, instance, int(n_features), out_dir=out_dir)
    return _xai_result(out_dir)


def op_shap_flow(model, prediction_dir, session_id, n_features=20, direction=None, out_dir=None):
    import xai
    xai.shap_instance(model, xai.flow_instance(prediction_dir, session_id, direction), int(n_features),
                      out_dir=out_dir)
    return _xai_result(out_dir)


def op_lime_flow(model, prediction_dir, session_id, n_features=10, direction=None, out_dir=None):
    import xai
    xai.lime_instance(model, xai.flow_instance(prediction_dir, session_id, direction), int(n_features),
                      out_dir=out_dir)
    return _xai_result(out_dir)


def op_poison(model, attack, rate, target_class=None):
    import attacks
    return {'path': attacks.poison(model, attack, rate, target_class if target_class not in ('', None) else None)}


def op_ctgan_generate(model, samples=None, epochs=100, source_class=1):
    import attacks
    return attacks.ctgan_generate(model, samples, epochs, source_class)


def op_ping():
    return {'pid': os.getpid()}


OPS = {name[3:]: fn for name, fn in globals().items() if name.startswith('op_')}


def run(op, args):
    if op not in OPS:
        raise ValueError(f'unknown operation {op!r}')
    return OPS[op](**(args or {}))


def serve():
    replies = os.fdopen(3, 'w', buffering=1)
    send = lambda msg: replies.write(json.dumps(msg, default=str) + '\n')
    send({'ready': True, 'pid': os.getpid()})
    for line in sys.stdin:
        if not line.strip():
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get('id')
            t0 = time.time()
            result = run(req['op'], req.get('args'))
            sys.stdout.flush()
            sys.stderr.flush()
            send({'id': req_id, 'ok': True, 'result': result, 'seconds': round(time.time() - t0, 3)})
        except Exception as e:  # noqa: BLE001  a failed job must not stop the worker
            trace = traceback.format_exc()
            print(trace, file=sys.stderr, flush=True)
            send({'id': req_id, 'ok': False, 'error': str(e) or type(e).__name__, 'trace': trace})


if __name__ == '__main__':
    if len(sys.argv) == 1:
        serve()
    elif len(sys.argv) in (2, 3):
        print(json.dumps(run(sys.argv[1], json.loads(sys.argv[2]) if len(sys.argv) == 3 else {}), default=str))
    else:
        sys.exit(__doc__)
