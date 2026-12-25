const { createGroqClient } = require('../src/rag-generator');
const { GROQ_MODEL } = require('../src/rag.config');
const { MAX_COMPLETION_TOKENS: DEFAULT_COMPLETION_BUDGET } = require('../src/clause.config');
const { CLAUSE_RESPONSE_SCHEMA, strictJsonResponseFormat, getSchemaRequestDiagnostics } = require('../src/groq-response-schemas');
const { SYSTEM_PROMPT, buildUserPrompt } = require('../src/clause-extractor');
const { getCompletionRequestDiagnostics } = require('../src/request-diagnostics');

const responseFormat = strictJsonResponseFormat('contract_clauses', CLAUSE_RESPONSE_SCHEMA);
const clausePatterns = [
  'The customer shall pay all undisputed invoice amounts within thirty days after receiving an accurate invoice. Late amounts accrue interest at one percent per month, subject to the maximum rate allowed by applicable law.',
  'Either party may terminate this agreement for material breach if the breach remains uncured for thirty days after written notice describing the breach in reasonable detail.',
  'Each party shall protect the other party confidential information using at least reasonable care and shall use it only to perform obligations under this agreement.',
  'The supplier will indemnify the customer against third party claims arising from infringement by the supplier deliverables, subject to prompt notice and reasonable cooperation.',
  'The supplier will maintain administrative, technical, and physical safeguards designed to protect personal information and will notify the customer promptly after discovering a security incident.',
  'Neither party may assign this agreement without the other party written consent, except to an affiliate or successor in connection with a merger or sale of substantially all assets.',
  'This agreement renews automatically for successive one year terms unless either party provides written notice of nonrenewal at least sixty days before the current term expires.',
  'The supplier shall maintain commercially reasonable insurance coverage and provide certificates of insurance upon the customer reasonable written request.',
];

function makeChunks(targetCharacters, chunkCount) {
  const perChunk = Math.floor(targetCharacters / chunkCount);
  return Array.from({ length: chunkCount }, (_, index) => {
    const sectionNumber = index + 1;
    const lead = `Section ${sectionNumber}. ${['Payment', 'Termination', 'Confidentiality', 'Indemnity', 'Security', 'Assignment', 'Renewal', 'Insurance'][index % 8]}. `;
    let text = lead;
    while (text.length < perChunk) text += `${clausePatterns[index % clausePatterns.length]} `;
    text = text.slice(0, perChunk).trimEnd();
    return { documentId: 'synthetic-contract', chunkIndex: sectionNumber, text };
  });
}

function safeFailure(error) {
  const body = error?.error && typeof error.error === 'object' ? error.error : {};
  return {
    status: error?.status ?? null,
    code: body.code ?? null,
    type: body.type ?? null,
    param: body.param ?? null,
    schemaCode: body.schema_code ?? null,
    schemaKind: body.schema_kind ?? null,
    schemaPath: body.schema_path ?? null,
    failedGenerationFieldPresent: Object.prototype.hasOwnProperty.call(body, 'failed_generation'),
    failedGenerationCharacters: typeof body.failed_generation === 'string' ? body.failed_generation.length : null,
    failedGenerationPresent: typeof body.failed_generation === 'string' && body.failed_generation.length > 0,
  };
}

async function runProbe(groq, { targetCharacters, chunkCount, completionBudget, reasoningEffort }) {
  const chunks = makeChunks(targetCharacters, chunkCount);
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: buildUserPrompt('synthetic-contract', chunks) },
  ];
  const request = {
    model: GROQ_MODEL,
    messages,
    response_format: responseFormat,
    temperature: 0,
    max_completion_tokens: completionBudget,
    ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
  };
  const diagnostics = {
    ...getSchemaRequestDiagnostics(GROQ_MODEL, responseFormat),
    ...getCompletionRequestDiagnostics({
      messages,
      chunks,
      model: GROQ_MODEL,
      maxCompletionTokens: completionBudget,
      temperature: 0,
      reasoningEffort,
    }),
  };
  try {
    const completion = await groq.chat.completions.create(request);
    const content = completion.choices?.[0]?.message?.content ?? '';
    let parsed;
    try { parsed = JSON.parse(content); } catch { parsed = null; }
    const usage = completion.usage || {};
    const result = {
      ok: Boolean(parsed && Array.isArray(parsed.clauses)),
      finishReason: completion.choices?.[0]?.finish_reason ?? null,
      returnedClauseCount: Array.isArray(parsed?.clauses) ? parsed.clauses.length : null,
      inputCharacters: diagnostics.input.inputCharacters,
      estimatedInputTokens: diagnostics.input.estimatedInputTokens,
      retrievedChunkCount: chunkCount,
      retrievedChunkTextCharacters: diagnostics.input.retrievedChunkTextCharacters,
      maxCompletionTokens: completionBudget,
      reasoningEffort: reasoningEffort || 'not sent; Groq model default',
      promptTokens: usage.prompt_tokens ?? null,
      completionTokens: usage.completion_tokens ?? null,
      reasoningTokens: usage.completion_tokens_details?.reasoning_tokens ?? null,
    };
    console.log(JSON.stringify(result));
    return result;
  } catch (error) {
    const result = {
      ok: false,
      inputCharacters: diagnostics.input.inputCharacters,
      estimatedInputTokens: diagnostics.input.estimatedInputTokens,
      retrievedChunkCount: chunkCount,
      retrievedChunkTextCharacters: diagnostics.input.retrievedChunkTextCharacters,
      maxCompletionTokens: completionBudget,
      reasoningEffort: reasoningEffort || 'not sent; Groq model default',
      responseMetadata: safeFailure(error),
    };
    console.log(JSON.stringify(result));
    return result;
  }
}

async function main() {
  const groq = createGroqClient();
  const probes = [
    { targetCharacters: 2_000, chunkCount: 2, completionBudget: 3_000 },
    { targetCharacters: 8_000, chunkCount: 8, completionBudget: 3_000 },
    { targetCharacters: 16_000, chunkCount: 24, completionBudget: 3_000 },
    { targetCharacters: 24_000, chunkCount: 48, completionBudget: 3_000 },
    { targetCharacters: 24_000, chunkCount: 48, completionBudget: 6_000 },
    { targetCharacters: 24_000, chunkCount: 48, completionBudget: 12_000 },
    { targetCharacters: 24_000, chunkCount: 48, completionBudget: DEFAULT_COMPLETION_BUDGET, reasoningEffort: 'low' },
  ];
  let failed = false;
  for (const probe of probes) {
    const result = await runProbe(groq, probe);
    failed ||= !result.ok;
  }
  console.log(JSON.stringify({ result: failed ? 'one_or_more_probes_failed' : 'all_probes_returned_valid_clause_json' }));
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  // Keep setup failures content-free; never print provider messages or stack traces.
  console.log(JSON.stringify({ probe: 'setup', ok: false, errorName: error?.name || 'Error' }));
  process.exitCode = 1;
});
