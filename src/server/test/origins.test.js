const test = require('node:test');
const assert = require('node:assert');

const load = (env) => {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  delete require.cache[require.resolve('../utils/origins')];
  const origins = require('../utils/origins').allowedOrigins();
  process.env = saved;
  return origins;
};

test('EXTRA_ORIGINS adds forwarded addresses and ignores bad entries', () => {
  const origins = load({ REACT_APP_API_URL: '', EXTRA_ORIGINS: ' http://localhost:3001/ , not a url,https://lab.example.org:8443' });
  assert.ok(origins.includes('http://localhost:3000'));
  assert.ok(origins.includes('http://localhost:3001'));
  assert.ok(origins.includes('https://lab.example.org:8443'));
  assert.ok(!origins.some((o) => o.includes('not a url')));
});

test('without EXTRA_ORIGINS only the defaults and the API site are allowed', () => {
  const origins = load({ REACT_APP_API_URL: 'https://ndr.example.org', EXTRA_ORIGINS: '' });
  assert.ok(origins.includes('https://ndr.example.org'));
  assert.ok(!origins.includes('http://localhost:3001'));
});
