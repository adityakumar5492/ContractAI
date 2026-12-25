const { createGroqClient } = require('../src/rag-generator');
const { GROQ_MODEL } = require('../src/rag.config');
const { MAX_COMPLETION_TOKENS } = require('../src/risk.config');
const { RISK_RESPONSE_SCHEMA, strictJsonResponseFormat } = require('../src/groq-response-schemas');
const { SYSTEM_PROMPT, buildUserPrompt, validateRiskFindings } = require('../src/risk-analyzer');

const clauses = [
  { type: 'LIABILITY', title: 'Liability cap', summary: 'The agreement contains a broad uncapped liability obligation.',
    quotedText: 'The customer shall be liable for all losses arising from its use of the services.', sourceChunks: [0] },
  { type: 'INDEMNIFICATION', title: 'Customer indemnity', summary: 'The customer indemnifies the supplier for a broad set of claims.',
    quotedText: 'Customer will defend, indemnify, and hold harmless Supplier against any and all claims.', sourceChunks: [3] },
  { type: 'TERMINATION', title: 'Termination notice', summary: 'The customer must give lengthy advance notice to terminate.',
    quotedText: 'Customer may terminate this Agreement only by providing one hundred twenty days written notice.', sourceChunks: [6] },
  { type: 'DATA_PROTECTION', title: 'Incident notice', summary: 'The supplier has no fixed deadline for reporting a security incident.',
    quotedText: 'Supplier will notify Customer after becoming aware of a security incident.', sourceChunks: [9] },
  { type: 'PAYMENT', title: 'Invoice disputes', summary: 'Invoices are due quickly, with limited dispute mechanics.',
    quotedText: 'Customer shall pay each invoice within fifteen days of receipt.', sourceChunks: [12] },
  { type: 'CONFIDENTIALITY', title: 'Confidentiality term', summary: 'Confidentiality duties continue indefinitely.',
    quotedText: 'The confidentiality obligations shall survive termination without limitation in time.', sourceChunks: [15] },
];
const policyChunks = [
  { documentId: 'synthetic-policy-1', chunkIndex: 2,
    text: 'Customer agreements must cap aggregate liability at fees paid in the previous twelve months. Indemnities should be limited to third-party claims caused by the indemnifying party.' },
  { documentId: 'synthetic-policy-2', chunkIndex: 5,
    text: 'Security incidents must be reported within seventy-two hours after confirmation. Customer termination notice should not exceed thirty days.' },
];

function safeErrorMetadata(error) {
  let provider = error?.error;
  if (typeof provider === 'string') {
    try { provider = JSON.parse(provider); } catch { provider = null; }
  }
  const nested = provider?.error && typeof provider.error === 'object' ? provider.error : provider;
  return {
    status: error?.status ?? error?.statusCode ?? null,
    type: nested?.type ?? null,
    code: nested?.code ?? null,
    failedGenerationPresent: typeof nested?.failed_generation === 'string' && nested.failed_generation.length > 0,
    failedGenerationCharacters: typeof nested?.failed_generation === 'string' ? nested.failed_generation.length : null,
  };
}

function makeStressClauses(count) {
  return Array.from({ length: count }, (_, index) => {
    const base = clauses[index % clauses.length];
    const quote = `Section ${index + 1}. ${base.quotedText}`;
    return {
      ...base,
      title: `${base.title} ${index + 1}`,
      summary: `${base.summary} This synthetic provision is numbered ${index + 1}.`,
      quotedText: quote,
      sourceChunks: [index * 3],
    };
  });
}

async function run(groq, reasoningEffort, activeClauses = clauses) {
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: buildUserPrompt('synthetic-contract', activeClauses, policyChunks) },
  ];
  const request = {
    model: GROQ_MODEL,
    messages,
    response_format: strictJsonResponseFormat('contract_risk_findings', RISK_RESPONSE_SCHEMA),
    temperature: 0,
    max_completion_tokens: MAX_COMPLETION_TOKENS,
    ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
  };
  const result = {
    case: reasoningEffort || 'model-default',
    model: GROQ_MODEL,
    schemaName: request.response_format.json_schema.name,
    strict: request.response_format.json_schema.strict,
    maxCompletionTokens: MAX_COMPLETION_TOKENS,
    reasoningEffort: reasoningEffort || 'not sent',
    messageRoles: messages.map(({ role }) => role),
    inputCharacters: messages.reduce((total, message) => total + message.content.length, 0),
    clauseCount: activeClauses.length,
    policyChunkCount: policyChunks.length,
  };
  try {
    const completion = await groq.chat.completions.create(request);
    const choice = completion.choices?.[0];
    let parsed;
    try { parsed = JSON.parse(choice?.message?.content ?? ''); } catch { parsed = null; }
    const validated = parsed ? validateRiskFindings(parsed, activeClauses,
      [...new Set(policyChunks.map((chunk) => chunk.documentId))]) : null;
    console.log(JSON.stringify({
      ...result,
      ok: Array.isArray(validated),
      findingCount: validated?.length ?? null,
      finishReason: choice?.finish_reason ?? null,
      contentEmpty: typeof choice?.message?.content !== 'string' || !choice.message.content,
      promptTokens: completion.usage?.prompt_tokens ?? null,
      completionTokens: completion.usage?.completion_tokens ?? null,
      reasoningTokens: completion.usage?.completion_tokens_details?.reasoning_tokens ?? null,
    }));
  } catch (error) {
    console.log(JSON.stringify({ ...result, ok: false, responseMetadata: safeErrorMetadata(error) }));
  }
}

async function main() {
  const groq = createGroqClient();
  const selected = process.argv[2];
  if (selected === 'stress') {
    const stressClauses = makeStressClauses(18);
    await run(groq, null, stressClauses);
    await run(groq, 'low', stressClauses);
    return;
  }
  const cases = [null, 'low'];
  for (const effort of cases) {
    if (selected && selected !== (effort || 'model-default')) continue;
    await run(groq, effort);
  }
}

main().catch((error) => {
  console.log(JSON.stringify({ case: 'setup', ok: false, errorName: error?.name || 'Error' }));
  process.exitCode = 1;
});
