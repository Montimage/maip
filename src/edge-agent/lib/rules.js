// Rule workspace on the edge: MAIP pushes its rule XMLs, the agent compiles them into
// RULES_DIR/rules/*.so, and mmt_security runs with cwd=RULES_DIR so it loads ./rules.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RULES_DIR, COMPILE_BIN } = require('./config');

const XML_DIR = path.join(RULES_DIR, 'xml');
const SO_DIR = path.join(RULES_DIR, 'rules'); // must be named "rules" for mmt_security
const SAFE_XML = /^[\w.-]{1,128}\.xml$/;
const MAX_RULES = 1000;

function compileOne(xmlPath) {
  const out = path.join(SO_DIR, path.basename(xmlPath).replace(/\.xml$/i, '.so'));
  try {
    execFileSync(COMPILE_BIN, [out, xmlPath], { stdio: 'ignore', timeout: 60000 });
    return fs.existsSync(out);
  } catch (e) {
    return false;
  }
}

/** Replace the workspace with `files` ([{ name, xml }]) and compile them. */
function syncRules(files) {
  if (!Array.isArray(files) || files.length > MAX_RULES) {
    throw Object.assign(new Error('files must be an array of at most 1000 rules'), { status: 400 });
  }
  fs.rmSync(RULES_DIR, { recursive: true, force: true });
  fs.mkdirSync(XML_DIR, { recursive: true });
  fs.mkdirSync(SO_DIR, { recursive: true });

  let compiled = 0;
  let failed = 0;
  for (const f of files) {
    if (!f || typeof f.name !== 'string' || !SAFE_XML.test(f.name) || typeof f.xml !== 'string') {
      failed++;
      continue;
    }
    const xmlPath = path.join(XML_DIR, f.name);
    fs.writeFileSync(xmlPath, f.xml, 'utf8');
    if (compileOne(xmlPath)) compiled++; else failed++;
  }
  // Without compiled rules mmt_security falls back to the package defaults
  if (compiled === 0) fs.rmSync(SO_DIR, { recursive: true, force: true });
  return { compiled, failed };
}

module.exports = { syncRules };
