const { createGroqClient } = require('../src/rag-generator');
const { GROQ_MODEL } = require('../src/rag.config');
const { MAX_COMPLETION_TOKENS } = require('../src/clause.config');
const { CLAUSE_RESPONSE_SCHEMA, createClauseResponseSchema, strictJsonResponseFormat, getSchemaRequestDiagnostics } = require('../src/groq-response-schemas');
const { SYSTEM_PROMPT, buildPromptChunks, buildUserPrompt } = require('../src/clause-extractor');

const clone = (value) => JSON.parse(JSON.stringify(value));

function errorMetadata(error) {
  const body = error?.error && typeof error.error === 'object' ? error.error : {};
  return {
    status: error?.status ?? null,
    code: body.code ?? null,
    type: body.type ?? null,
    param: body.param ?? null,
    schemaCode: body.schema_code ?? null,
    schemaKind: body.schema_kind ?? null,
    schemaPath: body.schema_path ?? null,
    failedGenerationPresent: body.failed_generation !== undefined && body.failed_generation !== null,
  };
}

async function probe(groq, name, schema, expectedProperty = 'clauses', messages = [
  { role: 'system', content: 'Return the requested JSON object. This is a schema connectivity test.' },
  { role: 'user', content: 'Return one clause: type NOTICE, title Notice, summary Written notice required, quotedText The vendor must provide written notice at least 30 days before termination., sourceChunks ["CHUNK_A1"].' },
], requireClause = expectedProperty === 'clauses') {
  const responseFormat = strictJsonResponseFormat(name, schema);
  const diagnostics = getSchemaRequestDiagnostics(GROQ_MODEL, responseFormat);
  try {
    const completion = await groq.chat.completions.create({
      model: GROQ_MODEL,
      messages,
      response_format: responseFormat,
      temperature: 0,
      max_completion_tokens: MAX_COMPLETION_TOKENS,
      reasoning_effort: 'low',
    });
    let parsed;
    try { parsed = JSON.parse(completion.choices?.[0]?.message?.content ?? ''); } catch { parsed = null; }
    const clauseCount = Array.isArray(parsed?.clauses) ? parsed.clauses.length : null;
    const result = {
      probe: name,
      ok: Boolean(parsed && Object.prototype.hasOwnProperty.call(parsed, expectedProperty) &&
        (!requireClause || clauseCount > 0)),
      finishReason: completion.choices?.[0]?.finish_reason ?? null,
      topLevelProperties: parsed && typeof parsed === 'object' ? Object.keys(parsed) : [],
      clauseCount,
      clauseItemPropertyNames: clauseCount > 0 && parsed.clauses[0] && typeof parsed.clauses[0] === 'object'
        ? Object.keys(parsed.clauses[0]) : [],
      requestDiagnostics: diagnostics,
    };
    console.log(JSON.stringify(result));
    return result.ok;
  } catch (error) {
    console.log(JSON.stringify({
      probe: name,
      ok: false,
      errorName: error?.name || 'Error',
      causeName: error?.cause?.name || null,
      requestDiagnostics: diagnostics,
      responseMetadata: errorMetadata(error),
    }));
    return false;
  }
}

async function main() {
  const groq = createGroqClient();
  const minimalSchema = {
    type: 'object',
    properties: { ok: { type: 'boolean' } },
    required: ['ok'],
    additionalProperties: false,
  };
  const minimalOk = await probe(groq, 'minimal_clause_schema_probe', minimalSchema, 'ok');
  if (!minimalOk) {
    console.log(JSON.stringify({ result: 'minimal_schema_failed; actual_schema_not_attributed' }));
    process.exitCode = 1;
    return;
  }

  const syntheticChunk = {
    documentId: 'schema-probe-document',
    chunkIndex: 1,
    text: 'The vendor must provide written notice at least 30 days before termination.',
  };
  const promptChunks = buildPromptChunks([syntheticChunk]);
  const clauseSchema = createClauseResponseSchema(promptChunks.map((chunk) => chunk.referenceId));
  const exactOk = await probe(groq, 'contract_clauses', clauseSchema);
  if (exactOk) {
    const actualPromptOk = await probe(
      groq,
      'contract_clauses',
      clauseSchema,
      'clauses',
      [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserPrompt(syntheticChunk.documentId, promptChunks) },
      ],
      true,
    );
    console.log(JSON.stringify({ result: actualPromptOk
      ? 'exact_schema_and_actual_prompt_shape_succeeded'
      : 'exact_schema_succeeded_but_actual_prompt_shape_failed' }));
    if (!actualPromptOk) process.exitCode = 1;
    return;
  }

  const noEnums = clone(CLAUSE_RESPONSE_SCHEMA);
  // Clause schema has no nullable field; first incremental simplification removes only enums.
  noEnums.properties.clauses.items.properties.type = { type: 'string' };
  const noEnumOk = await probe(groq, 'clause_schema_without_type_enum', noEnums);
  if (noEnumOk) {
    console.log(JSON.stringify({ result: 'type_enum_is_incompatible' }));
    process.exitCode = 1;
    return;
  }

  const noReferenceEnum = clone(clauseSchema);
  delete noReferenceEnum.properties.clauses.items.properties.sourceChunks.items.enum;
  const noReferenceEnumOk = await probe(groq, 'clause_schema_without_reference_id_enum', noReferenceEnum);
  if (noReferenceEnumOk) {
    console.log(JSON.stringify({ result: 'reference_id_enum_is_incompatible' }));
    process.exitCode = 1;
    return;
  }
  console.log(JSON.stringify({ result: 'minimal_succeeded_but_clause_schema_still_failed_after_type_enum_and_reference_enum_removal' }));
  process.exitCode = 1;
}

main().catch((error) => {
  // Do not print exception messages or stack frames; they may contain request data.
  console.log(JSON.stringify({
    probe: 'setup', ok: false,
    errorName: error?.name || 'Error',
    apiKeyConfigured: Boolean(process.env.GROQ_API_KEY),
  }));
  process.exitCode = 1;
});
