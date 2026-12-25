const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getRiskProvider,
  getModel,
  requestRiskCompletion,
} = require('../src/risk-provider');
const { RISK_RESPONSE_SCHEMA } = require('../src/groq-response-schemas');
const { parseRiskJson, validateRiskFindings } = require('../src/risk-analyzer');
const { GROQ_MODEL } = require('../src/rag.config');

const clause = {
  type: 'LIABILITY',
  title: 'Liability cap',
  summary: 'No cap is specified.',
  quotedText: 'The customer has unlimited liability.',
  sourceChunks: [7],
};
const validFinding = {
  category: 'LIABILITY',
  severity: 'HIGH',
  title: 'Uncapped exposure',
  description: 'The customer may face uncapped liability.',
  evidence: 'The customer has unlimited liability.',
  sourceChunks: [7],
  relatedPolicyId: 'policy-9',
};
const messages = [
  { role: 'system', content: 'Use only grounded evidence.' },
  { role: 'user', content: 'Analyze synthetic contract data.' },
];
const responseText = JSON.stringify({ findings: [validFinding] });

test('provider selection defaults to Groq and uses configured Gemini model', () => {
  assert.equal(getRiskProvider({}), 'groq');
  assert.equal(getRiskProvider({ AI_RISK_PROVIDER: 'GeMiNi' }), 'gemini');
  assert.equal(getModel('groq', {}, GROQ_MODEL), GROQ_MODEL);
  assert.equal(getModel('gemini', {}, GROQ_MODEL), 'gemini-2.5-flash');
  assert.equal(getModel('gemini', { GEMINI_MODEL: 'gemini-test' }, GROQ_MODEL), 'gemini-test');
  assert.throws(() => getRiskProvider({ AI_RISK_PROVIDER: 'other' }), /AI_RISK_PROVIDER/);
});

test('Groq request shape stays strict and returns through shared validators', async () => {
  let received;
  const content = await requestRiskCompletion({
    provider: 'groq', model: GROQ_MODEL, messages, schema: RISK_RESPONSE_SCHEMA,
    maxCompletionTokens: 3000,
    groqClient: { chat: { completions: { create: async (request) => {
      received = request;
      return { choices: [{ message: { content: responseText } }] };
    } } } },
  });
  assert.equal(received.model, GROQ_MODEL);
  assert.equal(received.response_format.json_schema.strict, true);
  assert.deepEqual(received.response_format.json_schema.schema, RISK_RESPONSE_SCHEMA);
  assert.equal(received.max_completion_tokens, 3000);
  assert.deepEqual(validateRiskFindings(parseRiskJson(content), [clause], ['policy-9']), [validFinding]);
});

test('Gemini uses official SDK structured JSON config and shared validators', async () => {
  let received;
  const content = await requestRiskCompletion({
    provider: 'gemini', model: 'gemini-2.5-flash', messages,
    schema: RISK_RESPONSE_SCHEMA, maxCompletionTokens: 3000,
    geminiClient: { models: { generateContent: async (request) => {
      received = request;
      return { text: responseText };
    } } },
  });
  assert.equal(received.model, 'gemini-2.5-flash');
  assert.deepEqual(received.contents, [{ role: 'user', parts: [{ text: messages[1].content }] }]);
  assert.equal(received.config.systemInstruction, messages[0].content);
  assert.equal(received.config.responseMimeType, 'application/json');
  assert.deepEqual(received.config.responseJsonSchema, RISK_RESPONSE_SCHEMA);
  assert.equal(received.config.temperature, 0);
  assert.equal(received.config.maxOutputTokens, 3000);
  assert.deepEqual(validateRiskFindings(parseRiskJson(content), [clause], ['policy-9']), [validFinding]);
});

test('malformed and incomplete Gemini JSON fails before application validation or persistence', async () => {
  for (const text of ['not json', '{"findings":[', '{"findings":[{}]}']) {
    const content = await requestRiskCompletion({
      provider: 'gemini', model: 'gemini-2.5-flash', messages,
      schema: RISK_RESPONSE_SCHEMA, maxCompletionTokens: 3000,
      geminiClient: { models: { generateContent: async () => ({ text }) } },
    });
    if (text === '{"findings":[{}]}') {
      assert.throws(() => validateRiskFindings(parseRiskJson(content), [clause]), /unsupported category/);
    } else {
      assert.throws(() => parseRiskJson(content), /malformed risk JSON/);
    }
  }
});
