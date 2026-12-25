const test = require('node:test');
const assert = require('node:assert/strict');
const { getCompletionRequestDiagnostics } = require('../src/request-diagnostics');
const { CLAUSE_REASONING_EFFORT } = require('../src/clause.config');
const { getRiskRequestDiagnostics } = require('../src/risk-analyzer');
const { RISK_RESPONSE_SCHEMA, strictJsonResponseFormat } = require('../src/groq-response-schemas');

test('completion diagnostics record prompt sizes and settings without prompt contents', () => {
  const messages = [
    { role: 'system', content: 'system instructions' },
    { role: 'user', content: 'synthetic prompt text' },
  ];
  const result = getCompletionRequestDiagnostics({
    messages,
    chunks: [{ text: 'synthetic contract text' }],
    model: 'openai/gpt-oss-20b',
    maxCompletionTokens: 6_000,
    temperature: 0,
  });

  assert.deepEqual(result.settings, {
    maxCompletionTokens: 6_000,
    maxTokensSent: false,
    temperature: 0,
    reasoningEffort: null,
    reasoningEffortSent: false,
    includeReasoningSent: false,
    topPSent: false,
    streamSent: false,
  });
  assert.equal(result.input.systemMessageCharacters, 19);
  assert.equal(result.input.userMessageCharacters, 21);
  assert.equal(result.input.inputCharacters, 40);
  assert.equal(result.input.estimatedInputTokens, 10);
  assert.equal(result.input.retrievedChunkCount, 1);
  assert.equal(result.input.retrievedChunkTextCharacters, 23);
  assert.doesNotMatch(JSON.stringify(result), /synthetic prompt text|synthetic contract text/);
});

test('clause extraction explicitly uses the validated GPT-OSS reasoning effort', () => {
  assert.equal(CLAUSE_REASONING_EFFORT, 'low');
  const result = getCompletionRequestDiagnostics({
    messages: [{ role: 'user', content: 'synthetic clause prompt' }],
    chunks: [{ text: 'synthetic source' }],
    model: 'openai/gpt-oss-20b',
    maxCompletionTokens: 6_000,
    temperature: 0,
    reasoningEffort: CLAUSE_REASONING_EFFORT,
  });
  assert.equal(result.settings.reasoningEffort, 'low');
  assert.equal(result.settings.reasoningEffortSent, true);
});

test('risk request diagnostics capture safe counts and the actual default reasoning budget', () => {
  const messages = [
    { role: 'system', content: 'risk system prompt' },
    { role: 'user', content: 'synthetic policy and clause context' },
  ];
  const diagnostics = getRiskRequestDiagnostics({
    model: 'openai/gpt-oss-20b',
    responseFormat: strictJsonResponseFormat('contract_risk_findings', RISK_RESPONSE_SCHEMA),
    messages,
    clauses: [{ quotedText: 'synthetic quoted clause' }],
    policyChunks: [{ text: 'synthetic policy text' }],
    maxCompletionTokens: 3_000,
  });
  assert.equal(diagnostics.settings.maxCompletionTokens, 3_000);
  assert.equal(diagnostics.settings.reasoningEffort, 'not sent (model default)');
  assert.equal(diagnostics.input.clauseCount, 1);
  assert.equal(diagnostics.input.clauseQuoteCharacters, 23);
  assert.equal(diagnostics.input.policyChunkCount, 1);
  assert.equal(diagnostics.input.policyTextCharacters, 21);
  assert.doesNotMatch(JSON.stringify(diagnostics), /synthetic quoted clause|synthetic policy text|synthetic policy and clause context/);
});
