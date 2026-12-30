const express = require('express');
const router = express.Router();
const https = require('https');

const MODEL = () => process.env.OPENAI_MODEL || 'gpt-4o-mini';

// Helper to call OpenAI Chat Completions API
async function callOpenAIChat({ model, messages, temperature = 0.2, max_tokens = 350 }) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error('Missing OPENAI_API_KEY environment variable');
  }

  const payload = JSON.stringify({
    model: model || MODEL(),
    temperature,
    max_tokens,
    messages,
  });

  const options = {
    hostname: 'api.openai.com',
    path: '/v1/chat/completions',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
      'Content-Length': Buffer.byteLength(payload),
    },
  };

  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (res.statusCode >= 200 && res.statusCode < 300) {
            const text = json.choices?.[0]?.message?.content || '';
            const usage = json.usage; // { prompt_tokens, completion_tokens, total_tokens }
            resolve({ raw: json, text, usage, model: model || MODEL() });
          } else {
            reject(new Error(json.error?.message || `OpenAI API error: HTTP ${res.statusCode}`));
          }
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('error', (e) => reject(e));
    req.write(payload);
    req.end();
  });
}

function trimRecord(record, limit = 40) {
  if (!record || typeof record !== 'object') return {};
  const keys = Object.keys(record).filter(k => k !== 'key').slice(0, limit);
  const obj = {};
  for (const k of keys) {
    const v = record[k];
    obj[k] = typeof v === 'string' && v.length > 200 ? `${v.slice(0, 200)}...` : v;
  }
  return obj;
}

function buildSystemPrompt({ includeMitigations = true } = {}) {
  const base = [
    'You are a cybersecurity XAI assistant integrated in the MAIP platform.',
    '- Explain suspicious or malicious network flows in clear steps.',
    '- Use the provided features, probabilities, and XAI outputs (LIME/SHAP) to justify the reasoning.',
  ];
  if (includeMitigations) {
    base.push('- Propose actionable mitigations and, when relevant, suggest playbook-style steps (e.g., block IP, rate-limit, isolate host, collect forensics).');
  }
  base.push('- Keep answers concise, structured with bullet points, and avoid speculation beyond the provided data.');
  base.push('- Prefer short outputs (roughly 120–180 words) unless the user explicitly asks for more.');
  return base.join('\n');
}

// POST /api/assistant/explain/flow
// Body: { flowRecord, modelId, predictionId?, extra?: { probs?, shapValues?, limeValues? } }
router.post('/explain/flow', async (req, res) => {
  try {
    const { flowRecord, modelId, predictionId, extra = {} } = req.body || {};
    if (!flowRecord || !modelId) {
      return res.status(400).send({ error: 'Missing required fields: flowRecord, modelId' });
    }
    const trimmed = trimRecord(flowRecord);
    const messages = [
      { role: 'system', content: buildSystemPrompt({ includeMitigations: true }) },
      { role: 'user', content: `Model: ${modelId}\nPrediction ID: ${predictionId || 'N/A'}\nFlow features (subset):\n${JSON.stringify(trimmed, null, 2)}\n\nAdditional context:\n${JSON.stringify(extra, null, 2)}\n\nTask:\n- Explain in 3 brief bullets why this flow may be malicious.\n- Summarize in 1 bullet which features likely contributed most.\n- Provide 3 concise mitigation bullets (playbook-style).\n- Keep under ~220 words, but ensure complete sentences (do not cut off mid-sentence).` },
    ];
    const result = await callOpenAIChat({ messages, max_tokens: 320 });
    
    const tokensUsed = result.usage?.total_tokens || 0;
    console.log(`[Assistant] ${req.userId} used ${tokensUsed} tokens (${result.model})`);
    res.send({ text: result.text, model: result.model, tokenUsage: { thisRequest: tokensUsed } });
  } catch (e) {
    console.error('[Assistant] Error in /explain/flow:', e);
    res.status(500).send({ error: e.message || String(e) });
  }
});

// POST /api/assistant/explain/xai
// Body: { method: 'shap'|'lime', modelId, label?, explanation, context? }
router.post('/explain/xai', async (req, res) => {
  try {
    const { method, modelId, label, explanation, context = {} } = req.body || {};
    if (!method || !modelId || !Array.isArray(explanation)) {
      return res.status(400).send({ error: 'Missing required fields: method, modelId, explanation[]' });
    }
    // Only keep top 30 items to limit prompt size
    const topItems = explanation.slice(0, 30);
    const messages = [
      { role: 'system', content: buildSystemPrompt({ includeMitigations: false }) },
      { role: 'user', content: `Model: ${modelId}\nMethod: ${method}\nLabel: ${label || 'N/A'}\nTop explanation items (truncated):\n${JSON.stringify(topItems, null, 2)}\n\nContext:\n${JSON.stringify(context, null, 2)}\n\nTask:\n- Explain the XAI output (what the features indicate) in simple, brief bullet points.\n- Do not include any mitigation steps or recommendations.\n- Keep under ~120 words.` },
    ];
    const result = await callOpenAIChat({ messages, max_tokens: 200 });
    
    const tokensUsed = result.usage?.total_tokens || 0;
    console.log(`[Assistant] ${req.userId} used ${tokensUsed} tokens (${result.model})`);
    res.send({ text: result.text, model: result.model, tokenUsage: { thisRequest: tokensUsed } });
  } catch (e) {
    console.error('[Assistant] Error in /explain/xai:', e);
    res.status(500).send({ error: e.message || String(e) });
  }
});

// Whether the assistant is configured
router.get('/', (req, res) => {
  res.send({ ok: !!process.env.OPENAI_API_KEY, model: MODEL() });
});

module.exports = router;
