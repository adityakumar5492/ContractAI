const { createGroqClient } = require('../src/rag-generator');
const { GROQ_MODEL } = require('../src/rag.config');
const { MAX_COMPLETION_TOKENS } = require('../src/clause.config');
const { createClauseResponseSchema, strictJsonResponseFormat } = require('../src/groq-response-schemas');
const { SYSTEM_PROMPT, buildPromptChunks, buildUserPrompt, validateClauseOutput } = require('../src/clause-extractor');
const { CLAUSE_TYPES } = require('../src/clause.config');

const targetChunkCharacters = [816, 815, 815, 815, 815, 815, 815];
const clauseParagraphs = [
  'Payment. The customer shall pay undisputed invoices within thirty days after receipt. Late amounts accrue interest at one percent monthly, subject to applicable law. The customer may dispute an invoice in good faith by giving written notice with reasonable detail. The parties shall cooperate to resolve a dispute promptly, and the customer shall pay all undisputed portions when due.',
  'Term and termination. This agreement starts on the effective date and continues for one year. It renews automatically for successive one year periods unless either party gives written notice of nonrenewal at least sixty days before the current term ends. Either party may terminate for material breach if the breach remains uncured thirty days after written notice.',
  'Confidentiality. Each party shall protect the other party confidential information using at least reasonable care. A receiving party may use confidential information only to perform this agreement and may disclose it only to personnel who need access and are bound by confidentiality duties. These duties do not apply to information that is public without breach or independently developed.',
  'Indemnity. The supplier shall defend and indemnify the customer against third party claims that the supplier deliverables infringe intellectual property rights. The customer shall provide prompt notice and reasonable cooperation. The supplier may not settle a claim in a way that admits fault by the customer or imposes continuing duties without written consent.',
  'Security and privacy. The supplier shall maintain administrative, technical, and physical safeguards designed to protect personal information. The supplier shall notify the customer promptly after discovering a security incident and shall provide available information about its nature, impact, and remediation. The supplier shall process personal information only to provide the contracted services.',
  'Limitation of liability. Neither party is liable for indirect or consequential damages, except for confidentiality breaches, indemnity duties, fraud, or willful misconduct. Each party total aggregate liability shall not exceed fees paid or payable during the twelve months before the event giving rise to the claim.',
  'Assignment and insurance. Neither party may assign this agreement without the other party written consent, except to an affiliate or successor in a merger or sale of substantially all assets. The supplier shall maintain commercially reasonable insurance coverage and provide certificates upon reasonable written request.',
];

function makeSevenChunks() {
  return targetChunkCharacters.map((target, index) => {
    const base = `Synthetic Section ${index + 1}. ${clauseParagraphs[index]} `;
    const filler = 'The parties shall maintain accurate records, act reasonably, provide notices in writing, and cooperate in good faith to carry out their obligations under this agreement. ';
    const quotedTermCount = index < 3 ? 7 : 6;
    const quotedTerms = Array.from({ length: quotedTermCount }, (_, termIndex) =>
      ['"Customer"', '"Supplier"', '"Services"', '"Fees"'][termIndex % 4]).join(' and ');
    let text = `${base.slice(0, 160)} ${quotedTerms} ${base.slice(160)}`;
    while (text.length < target) text += filler;
    return { documentId: 'synthetic-contract', chunkIndex: index * 3, text: text.slice(0, target) };
  });
}

function metadata(error, promptChunks) {
  let body = error?.error;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  const provider = body && typeof body === 'object' ? body : error;
  const nested = provider?.error && typeof provider.error === 'object' ? provider.error : provider;
  const failedGeneration = nested?.failed_generation ?? provider?.failed_generation;
  let failedDocument = null;
  if (typeof failedGeneration === 'string') {
    try { failedDocument = JSON.parse(failedGeneration); } catch {}
  }
  const returnedReferences = Array.isArray(failedDocument?.clauses)
    ? failedDocument.clauses.flatMap((clause) => Array.isArray(clause?.sourceChunks) ? clause.sourceChunks : []) : [];
  const safeId = (value) => typeof value === 'string' && /^CHUNK_[A-Z]+\d{1,3}$/.test(value)
    ? value : '[invalid-format]';
  const requiredClauseKeys = ['type', 'title', 'summary', 'quotedText', 'sourceChunks'];
  const allowedIds = new Set(promptChunks.map((chunk) => chunk.referenceId));
  const clauseDiagnostics = Array.isArray(failedDocument?.clauses)
    ? failedDocument.clauses.slice(0, 48).map((clause) => {
      const refs = Array.isArray(clause?.sourceChunks) ? clause.sourceChunks : [];
      return {
        keys: clause && typeof clause === 'object' ? Object.keys(clause).sort() : [],
        missingRequiredKeys: requiredClauseKeys.filter((key) => !clause || !Object.prototype.hasOwnProperty.call(clause, key)),
        typeAllowed: CLAUSE_TYPES.includes(clause?.type),
        titleType: typeof clause?.title,
        titleCharacters: typeof clause?.title === 'string' ? clause.title.length : null,
        summaryType: typeof clause?.summary,
        summaryCharacters: typeof clause?.summary === 'string' ? clause.summary.length : null,
        quotedTextType: typeof clause?.quotedText,
        quotedTextCharacters: typeof clause?.quotedText === 'string' ? clause.quotedText.length : null,
        sourceChunksArray: Array.isArray(clause?.sourceChunks),
        sourceReferenceIds: refs.map(safeId),
        allReferencesAllowed: refs.every((id) => typeof id === 'string' && allowedIds.has(id)),
        duplicateReferences: new Set(refs).size !== refs.length,
      };
    }) : [];
  return {
    errorName: error?.name ?? null,
    errorKeys: error && typeof error === 'object' ? Object.keys(error).sort() : [],
    bodyKeys: provider && typeof provider === 'object' ? Object.keys(provider).sort() : [],
    nestedErrorKeys: nested && typeof nested === 'object' ? Object.keys(nested).sort() : [],
    responseStatus: error?.response?.status ?? error?.statusCode ?? error?.status ?? null,
    status: error?.status ?? null,
    code: nested?.code ?? provider?.code ?? null,
    type: nested?.type ?? provider?.type ?? null,
    param: nested?.param ?? provider?.param ?? null,
    schemaCode: nested?.schema_code ?? provider?.schema_code ?? null,
    schemaKind: nested?.schema_kind ?? provider?.schema_kind ?? null,
    schemaPath: nested?.schema_path ?? provider?.schema_path ?? null,
    failedGenerationPresent: typeof failedGeneration === 'string' && failedGeneration.length > 0,
    failedGenerationCharacters: typeof failedGeneration === 'string' ? failedGeneration.length : null,
    failedGenerationJsonParsed: Boolean(failedDocument),
    failedClauseCount: Array.isArray(failedDocument?.clauses) ? failedDocument.clauses.length : null,
    clauseDiagnostics,
    returnedReferenceIds: returnedReferences.slice(0, 1152).map(safeId),
    returnedReferenceValueTypes: returnedReferences.slice(0, 1152).map((value) => typeof value),
    allowedReferenceIds: promptChunks.map((chunk) => chunk.referenceId),
  };
}

function summarize(request, result, caseName) {
  const choice = result?.choices?.[0];
  const content = choice?.message?.content;
  return {
    case: caseName,
    ok: Boolean(result),
    responseMetadata: result ? null : request.failureMetadata,
    finishReason: choice?.finish_reason ?? null,
    contentEmpty: typeof content !== 'string' || content.length === 0,
    contentCharacters: typeof content === 'string' ? content.length : null,
    promptTokens: result?.usage?.prompt_tokens ?? null,
    completionTokens: result?.usage?.completion_tokens ?? null,
    reasoningTokens: result?.usage?.completion_tokens_details?.reasoning_tokens ?? null,
    maxCompletionTokens: MAX_COMPLETION_TOKENS,
    temperature: 0,
    messageRoles: request.messages.map((message) => message.role),
    inputCharacters: request.messages.reduce((n, message) => n + message.content.length, 0),
    systemMessageCharacters: request.messages.filter((message) => message.role === 'system').reduce((n, message) => n + message.content.length, 0),
    userMessageCharacters: request.messages.filter((message) => message.role === 'user').reduce((n, message) => n + message.content.length, 0),
    chunkCount: 7,
    chunkTextCharacters: targetChunkCharacters.reduce((a, b) => a + b, 0),
    reasoningEffort: request.reasoning_effort ?? 'not sent (model default)',
    reasoningFormat: request.reasoning_format ?? 'not sent',
    responseFormatType: request.response_format.type,
    schemaName: request.response_format.json_schema.name,
    strict: request.response_format.json_schema.strict,
  };
}

async function run(groq, name, messages, promptChunks, extras = {}) {
  const request = {
    model: GROQ_MODEL,
    messages,
    response_format: strictJsonResponseFormat('contract_clauses',
      createClauseResponseSchema(promptChunks.map((chunk) => chunk.referenceId))),
    temperature: 0,
    max_completion_tokens: MAX_COMPLETION_TOKENS,
    ...extras,
  };
  try {
    const response = await groq.chat.completions.create(request);
    const output = summarize(request, response, name);
    let parsed;
    try { parsed = JSON.parse(response.choices?.[0]?.message?.content ?? ''); } catch { parsed = null; }
    let validated = null;
    try { validated = validateClauseOutput(parsed, promptChunks); } catch {}
    output.validClauseJson = Array.isArray(validated);
    output.clauseCount = Array.isArray(validated) ? validated.length : null;
    output.allQuotesBackendValidated = Array.isArray(validated);
    output.summaryDiffersFromQuote = Array.isArray(validated)
      ? validated.some((clause) => clause.summary !== clause.quotedText) : null;
    output.returnedReferenceIds = Array.isArray(parsed?.clauses)
      ? parsed.clauses.flatMap((clause) => Array.isArray(clause?.sourceChunks) ? clause.sourceChunks : []).slice(0, 1152) : [];
    output.mappedStoredChunkIndexes = Array.isArray(validated)
      ? [...new Set(validated.flatMap((clause) => clause.sourceChunks))].sort((a, b) => a - b) : [];
    console.log(JSON.stringify(output));
    return output;
  } catch (error) {
    request.failureMetadata = metadata(error, promptChunks);
    console.log(JSON.stringify(summarize(request, null, name)));
    return null;
  }
}

async function main() {
  const chunks = buildPromptChunks(makeSevenChunks());
  const userPrompt = buildUserPrompt('synthetic-contract', chunks);
  const defaultMessages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: userPrompt },
  ];
  const userOnlyMessages = [{ role: 'user', content: `${SYSTEM_PROMPT}\n\n${userPrompt}` }];
  const cases = [
    ['production-shaped-default', defaultMessages, {}],
    ['user-only-default', userOnlyMessages, {}],
    ['production-shaped-low', defaultMessages, { reasoning_effort: 'low' }],
    ['production-shaped-medium', defaultMessages, { reasoning_effort: 'medium' }],
    ['production-shaped-high', defaultMessages, { reasoning_effort: 'high' }],
    ['production-shaped-hidden-format', defaultMessages, { reasoning_format: 'hidden' }],
  ];
  const selectedCase = process.argv[2] || process.env.PROBE_CASE;
  const selectedCases = selectedCase
    ? cases.filter(([name]) => name === selectedCase)
    : cases;
  const groq = createGroqClient();
  for (const [name, messages, extras] of selectedCases) await run(groq, name, messages, chunks, extras);
}

main().catch((error) => {
  console.log(JSON.stringify({ case: 'setup', ok: false, errorName: error?.name || 'Error' }));
  process.exitCode = 1;
});
