/**
 * Persistent Python workers (deep-learning/worker.py) for every deep-learning job.
 *
 * Starting Python per job cost 8-15 s of TensorFlow import plus the model load each time. Instead,
 * each lane keeps one worker process alive, sends it jobs one at a time (FIFO) and the worker keeps
 * loaded models in memory. Two lanes, so a long training does not hold up predictions:
 *   interactive  predict, features, LIME and per-flow explanations
 *   batch        build, retrain, global SHAP, poisoning, CTGAN generation
 * MAIP_PY_LANES=1 runs everything in one process (less memory).
 *
 * Requests go to the worker's stdin and replies come back on fd 3; whatever the job prints
 * (stdout/stderr) is written to the job's log file, and Keras "Epoch x/y" lines are reported as
 * progress. A lane restarts its worker after a crash, stops it after MAIP_PY_IDLE_MS without jobs,
 * and recycles it after a training (TensorFlow does not give memory back).
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { DEEP_LEARNING_PATH, LOG_PATH, PYTHON_CMD } = require('../constants');

const WORKER_SCRIPT = path.join(DEEP_LEARNING_PATH, 'worker.py');
const IDLE_MS = Number(process.env.MAIP_PY_IDLE_MS || 15 * 60 * 1000);
const SINGLE_LANE = process.env.MAIP_PY_LANES === '1';
const LANE_OF = {
  build: 'batch', retrain: 'batch', shap: 'batch', poison: 'batch', ctgan_generate: 'batch',
};
const RECYCLE_AFTER = new Set(['build', 'retrain', 'ctgan_generate']); // free TF/torch memory
const EPOCH_RE = /Epoch\s+(\d+)\/(\d+)/g;

const quiet = process.env.NODE_ENV === 'production' && process.env.VERBOSE_SPAWN !== 'true';

class Lane {
  constructor(name) {
    this.name = name;
    this.proc = null;
    this.ready = null;      // promise resolved when the worker says it is ready
    this.queue = [];
    this.current = null;
    this.nextId = 1;
    this.idleTimer = null;
    this.logPath = path.join(LOG_PATH, `python-worker-${name}.log`);
  }

  start() {
    fs.mkdirSync(LOG_PATH, { recursive: true });
    const proc = spawn(PYTHON_CMD, ['-u', WORKER_SCRIPT], {
      cwd: DEEP_LEARNING_PATH,
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1', TF_CPP_MIN_LOG_LEVEL: process.env.TF_CPP_MIN_LOG_LEVEL || '2' },
    });
    this.proc = proc;
    let markReady;
    let failStart;
    this.ready = new Promise((resolve, reject) => { markReady = resolve; failStart = reject; });
    this.ready.catch(() => {});

    const onOutput = (chunk) => this.output(chunk.toString());
    proc.stdout.on('data', onOutput);
    proc.stderr.on('data', onOutput);
    proc.stdin.on('error', () => {});     // a dead worker is handled on 'exit'

    readline.createInterface({ input: proc.stdio[3] }).on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch (e) { return; }
      if (msg.ready) { markReady(); return; }
      const job = this.current;
      if (!job || msg.id !== job.id) return;
      this.finish(job, msg.ok ? null : Object.assign(new Error(msg.error), { trace: msg.trace }), msg.result);
    });

    proc.on('error', (err) => failStart(err));
    proc.on('exit', (code, signal) => {
      if (this.proc !== proc) return;      // an old worker we already replaced
      this.proc = null;
      failStart(new Error(`Python worker exited before it was ready (code ${code}, signal ${signal})`));
      const job = this.current;
      if (job) {
        const why = job.timedOut ? `timed out after ${job.timeoutMs / 1000} s` : `stopped (code ${code}, signal ${signal})`;
        this.finish(job, new Error(`${job.op}: Python worker ${why}; see ${job.logFile || this.logPath}`));
      }
    });
  }

  /** Route worker output to the current job's log (or the lane log) and parse epoch progress. */
  output(text) {
    const job = this.current;
    fs.appendFile(job && job.logFile ? job.logFile : this.logPath, text, () => {});
    if (!quiet) process.stdout.write(`[py:${this.name}] ${text}`);
    if (job && job.onProgress) {
      let m;
      let last = null;
      EPOCH_RE.lastIndex = 0;
      while ((m = EPOCH_RE.exec(text)) !== null) last = m;
      if (last) job.onProgress(Math.round((100 * Number(last[1])) / Number(last[2])));
    }
  }

  run(op, args, opts = {}) {
    return new Promise((resolve, reject) => {
      this.queue.push({ op, args, resolve, reject, ...opts });
      this.pump();
    });
  }

  async pump() {
    if (this.current || this.queue.length === 0) return;
    clearTimeout(this.idleTimer);
    const job = this.queue.shift();
    job.id = this.nextId++;
    this.current = job;
    try {
      if (!this.proc) this.start();
      await this.ready;
    } catch (err) {
      this.proc = null;
      this.finish(job, err);
      return;
    }
    if (job.logFile) fs.mkdirSync(path.dirname(job.logFile), { recursive: true });
    if (job.timeoutMs) {
      job.timer = setTimeout(() => {
        if (this.current === job && this.proc) {
          job.timedOut = true;
          this.proc.kill('SIGKILL');   // 'exit' fails the job
        }
      }, job.timeoutMs);
    }
    this.proc.stdin.write(`${JSON.stringify({ id: job.id, op: job.op, args: job.args })}\n`);
  }

  finish(job, err, result) {
    if (this.current !== job) return;
    clearTimeout(job.timer);
    this.current = null;
    if (err) job.reject(err); else job.resolve(result);
    if (RECYCLE_AFTER.has(job.op)) this.stop();
    if (this.queue.length) {
      this.pump();
    } else {
      this.idleTimer = setTimeout(() => this.stop(), IDLE_MS);
      if (this.idleTimer.unref) this.idleTimer.unref();
    }
  }

  stop() {
    const { proc } = this;
    this.proc = null;
    if (proc) {
      proc.stdin.end();                              // worker leaves its loop at end of input
      setTimeout(() => proc.kill('SIGKILL'), 5000).unref();
    }
  }
}

const lanes = {};
const laneFor = (op) => {
  const name = SINGLE_LANE ? 'main' : (LANE_OF[op] || 'interactive');
  if (!lanes[name]) lanes[name] = new Lane(name);
  return lanes[name];
};

/**
 * Run a worker operation (see worker.py OPS) and resolve with its result.
 * @param {string} op        e.g. 'predict', 'build', 'shap_flow'
 * @param {object} args      keyword arguments of the Python function
 * @param {object} [opts]    { logFile, onProgress(percent), timeoutMs }
 */
const run = (op, args = {}, opts = {}) => laneFor(op).run(op, args, opts);

/** Node-style callback variant for the callback-based connectors. */
const runCallback = (op, args, opts, callback) => {
  run(op, args, opts).then((result) => callback(null, result), (err) => {
    console.error(`[python] ${op} failed: ${err.message}`);
    callback(err);
  });
};

const status = () => Object.fromEntries(Object.values(lanes).map((l) => [l.name, {
  running: Boolean(l.proc), pid: l.proc ? l.proc.pid : null, busy: l.current ? l.current.op : null, queued: l.queue.length,
}]));

const stopAll = () => Object.values(lanes).forEach((l) => l.stop());
process.once('exit', () => Object.values(lanes).forEach((l) => l.proc && l.proc.kill('SIGKILL')));

module.exports = { run, runCallback, status, stopAll };
