/**
 * mmt-security rule management.
 *
 * Rule sources (XML) live in src/server/mmt-rules/xml and are compiled with
 * compile_rule into src/server/mmt-rules/rules/*.so (generated, not committed).
 * mmt_security loads `./rules` relative to its cwd, falling back to the
 * deb-installed /opt/mmt/security/rules only when ./rules is absent, so
 * detection runs with cwd=WORKSPACE.
 *
 * Adding/editing/removing rules is disabled unless ENABLE_RULE_EDITING=true.
 * Predefined rules (shipped XML) can never be edited or removed.
 */
const fs = require('fs');
const path = require('path');
const { runFile } = require('./safeExec');

const WORKSPACE = path.join(__dirname, '../mmt-rules');
const XML_DIR = path.join(WORKSPACE, 'xml');
const SO_DIR = path.join(WORKSPACE, 'rules'); // must be named "rules" for mmt_security
const USER_RULES_FILE = path.join(WORKSPACE, 'user-rules.json'); // ids added at runtime (gitignored)
const MAX_XML_BYTES = 256 * 1024;

const isEditingEnabled = () => process.env.ENABLE_RULE_EDITING === 'true';

function resolveBin(name) {
  const installed = `/opt/mmt/security/bin/${name}`;
  return fs.existsSync(installed) ? installed : name;
}
const SECURITY_BIN = resolveBin('mmt_security');
const COMPILE_BIN = resolveBin('compile_rule');

let rulesCache = null;

// Serialize compile/write operations so concurrent requests can't interleave
let lock = Promise.resolve();
const withLock = (fn) => {
  const run = lock.then(fn, fn);
  lock = run.catch(() => {});
  return run;
};

// rule id = numeric prefix of the file name, e.g. "200.detect_x.xml" -> "200"
const ruleIdOf = (file) => (file.match(/^(\d+)\./) || [])[1];
const listDir = (dir, ext) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(ext)) : []);
const fileForId = (dir, id, ext) => listDir(dir, ext).find((f) => ruleIdOf(f) === String(id));

function readUserRuleIds() {
  try {
    return new Set(JSON.parse(fs.readFileSync(USER_RULES_FILE, 'utf8')).map(Number));
  } catch (e) {
    return new Set();
  }
}
function writeUserRuleIds(set) {
  fs.writeFileSync(USER_RULES_FILE, JSON.stringify([...set]), 'utf8');
}

/** Compile one XML rule into `outDir`. Returns { ok, error }. */
async function compileRule(xmlPath, outDir = SO_DIR) {
  const out = path.join(outDir, path.basename(xmlPath).replace(/\.xml$/i, '.so'));
  try {
    await runFile(COMPILE_BIN, [out, xmlPath], { timeout: 120000 });
    if (!fs.existsSync(out)) return { ok: false, error: 'compile produced no .so' };
    return { ok: true };
  } catch (e) {
    // Keep the readable error lines, drop the execution trace
    const lines = String(e.stderr || e.stdout || e.message || '')
      .split(/\r?\n/)
      .filter((l) => l.trim() && !/Execution trace|^\s*\d+\.\s/.test(l));
    return { ok: false, error: (lines.join('\n') || 'compile failed').slice(0, 2000) };
  }
}

/**
 * Compile every XML whose .so is missing or older than its source, and prune
 * .so files without a source. The first build goes into a temporary folder that
 * is renamed at the end, so detection never sees a half-built rule set.
 */
function bootstrap() {
  return withLock(async () => {
    fs.mkdirSync(XML_DIR, { recursive: true });
    const xmls = listDir(XML_DIR, '.xml');
    const firstBuild = !fs.existsSync(SO_DIR);
    const outDir = firstBuild ? `${SO_DIR}.building` : SO_DIR;
    fs.rmSync(`${SO_DIR}.building`, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });

    const wanted = new Set(xmls.map((f) => f.replace(/\.xml$/i, '.so')));
    for (const so of listDir(outDir, '.so')) {
      if (!wanted.has(so)) fs.rmSync(path.join(outDir, so), { force: true });
    }

    let ready = 0;
    let failed = 0;
    for (const xml of xmls) {
      const xmlPath = path.join(XML_DIR, xml);
      const soPath = path.join(outDir, xml.replace(/\.xml$/i, '.so'));
      if (fs.existsSync(soPath) && fs.statSync(soPath).mtimeMs >= fs.statSync(xmlPath).mtimeMs) {
        ready++;
        continue;
      }
      const r = await compileRule(xmlPath, outDir);
      if (r.ok) ready++;
      else {
        failed++;
        console.warn(`[ruleManager] compile failed: ${xml} — ${r.error}`);
      }
    }

    if (ready === 0) {
      // No usable rule: remove the folder so mmt_security uses its predefined rules
      fs.rmSync(outDir, { recursive: true, force: true });
      if (!firstBuild) fs.rmSync(SO_DIR, { recursive: true, force: true });
    } else if (firstBuild) {
      fs.renameSync(outDir, SO_DIR);
    }
    rulesCache = null;
    console.log(`[ruleManager] ${ready} rules ready, ${failed} failed (${WORKSPACE})`);
  });
}

/** Parse `mmt_security -l` output into rule objects. */
function parseRules(text) {
  const rules = [];
  let cur = null;
  for (const line of String(text).split(/\r?\n/)) {
    const head = line.match(/^\d+\s*-\s*Rule id:\s*(\d+)/);
    if (head) {
      cur = { id: Number(head[1]), type: '', description: '', events: [] };
      rules.push(cur);
      continue;
    }
    if (!cur) continue;
    const m = line.match(/^\s*-\s*(type|description|event \d+)\s*:\s*(.*)$/);
    if (!m) continue;
    if (m[1] === 'type') cur.type = m[2].trim();
    else if (m[1] === 'description') cur.description = m[2].trim();
    else cur.events.push(m[2].trim());
  }
  return rules;
}

/** Rules mmt_security will load, annotated with XML availability and origin. */
async function listRules({ refresh = false } = {}) {
  if (rulesCache && !refresh) return rulesCache;
  const { stdout, stderr } = await runFile(SECURITY_BIN, ['-l'], { cwd: WORKSPACE, timeout: 60000 });
  const xmlIds = new Set(listDir(XML_DIR, '.xml').map(ruleIdOf).filter(Boolean));
  const userIds = readUserRuleIds();
  rulesCache = parseRules(`${stdout}\n${stderr}`)
    .map((r) => ({ ...r, hasXml: xmlIds.has(String(r.id)), userAdded: userIds.has(r.id) }))
    .sort((a, b) => a.id - b.id);
  return rulesCache;
}

/** Raw XML source of a rule by id, or null. */
function getRuleXml(id) {
  if (!/^\d+$/.test(String(id))) return null;
  const file = fileForId(XML_DIR, id, '.xml');
  return file ? fs.readFileSync(path.join(XML_DIR, file), 'utf8') : null;
}

function checkXml(xml, expectedId) {
  if (typeof xml !== 'string' || !xml.trim()) return 'Missing XML content';
  if (Buffer.byteLength(xml, 'utf8') > MAX_XML_BYTES) return `XML is larger than ${MAX_XML_BYTES / 1024} KB`;
  const m = xml.match(/property_id\s*=\s*["'](\d+)["']/);
  if (!m) return 'Could not find property_id="..." in the XML';
  if (m[1] !== String(expectedId)) {
    return `Rule ID mismatch: expected property_id="${expectedId}" but the XML has property_id="${m[1]}"`;
  }
  return null;
}

/** Add a user rule: write XML, compile it. Returns { ok, id } or { ok: false, error }. */
function addRule(filename, xml) {
  return withLock(async () => {
    const safe = path.basename(String(filename || ''));
    if (!/^\d{1,6}\.[A-Za-z0-9_-]{1,100}\.xml$/.test(safe)) {
      return { ok: false, error: 'Filename must be "<id>.<name>.xml" (letters, digits, _ or -), e.g. 300.my_rule.xml' };
    }
    const id = ruleIdOf(safe);
    const err = checkXml(xml, id);
    if (err) return { ok: false, error: err };
    const existing = fileForId(XML_DIR, id, '.xml');
    if (existing) return { ok: false, error: `Rule id ${id} already exists (${existing})` };

    fs.mkdirSync(SO_DIR, { recursive: true });
    const xmlPath = path.join(XML_DIR, safe);
    fs.writeFileSync(xmlPath, xml, 'utf8');
    const r = await compileRule(xmlPath);
    if (!r.ok) {
      fs.rmSync(xmlPath, { force: true });
      return r;
    }
    const userIds = readUserRuleIds();
    userIds.add(Number(id));
    writeUserRuleIds(userIds);
    rulesCache = null;
    return { ok: true, id: Number(id) };
  });
}

/** Replace a user-added rule's XML; restores the previous version if it won't compile. */
function updateRule(id, xml) {
  return withLock(async () => {
    if (!/^\d+$/.test(String(id)) || !readUserRuleIds().has(Number(id))) {
      return { ok: false, error: 'Only user-added rules can be edited' };
    }
    const err = checkXml(xml, id);
    if (err) return { ok: false, error: err };
    const file = fileForId(XML_DIR, id, '.xml');
    if (!file) return { ok: false, error: `Rule ${id} not found` };
    const xmlPath = path.join(XML_DIR, file);
    const backup = fs.readFileSync(xmlPath, 'utf8');
    fs.writeFileSync(xmlPath, xml, 'utf8');
    const r = await compileRule(xmlPath);
    if (!r.ok) {
      fs.writeFileSync(xmlPath, backup, 'utf8');
      await compileRule(xmlPath);
      return r;
    }
    rulesCache = null;
    return { ok: true, id: Number(id) };
  });
}

/** Remove a user-added rule (xml + so). */
function deleteRule(id) {
  return withLock(async () => {
    const userIds = readUserRuleIds();
    if (!/^\d+$/.test(String(id)) || !userIds.has(Number(id))) {
      return { ok: false, error: 'Only user-added rules can be removed' };
    }
    for (const [dir, ext] of [[XML_DIR, '.xml'], [SO_DIR, '.so']]) {
      const f = fileForId(dir, id, ext);
      if (f) fs.rmSync(path.join(dir, f), { force: true });
    }
    userIds.delete(Number(id));
    writeUserRuleIds(userIds);
    rulesCache = null;
    return { ok: true };
  });
}

module.exports = {
  WORKSPACE,
  XML_DIR,
  SO_DIR,
  isEditingEnabled,
  bootstrap,
  listRules,
  getRuleXml,
  addRule,
  updateRule,
  deleteRule,
};
