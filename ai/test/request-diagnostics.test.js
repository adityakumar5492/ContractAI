const test = require('node:test');
const assert = require('node:assert/strict');
const { getCompletionRequestDiagnostics } = require('../src/request-diagnostics');
const { CLAUSE_REASONING_EFFORT } = require('../src/clause.config');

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
