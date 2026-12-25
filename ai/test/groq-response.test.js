const test = require('node:test');
const assert = require('node:assert/strict');
const { RISK_CATEGORIES, RISK_SEVERITIES } = require('../src/risk.config');
const { CLAUSE_TYPES } = require('../src/clause.config');
const { RISK_RESPONSE_SCHEMA, CLAUSE_RESPONSE_SCHEMA, createClauseResponseSchema, strictJsonResponseFormat, getSchemaRequestDiagnostics } = require('../src/groq-response-schemas');
const { GROQ_MODEL } = require('../src/rag.config');
const { validateRiskFindings, parseRiskJson } = require('../src/risk-analyzer');
const { validateClauseOutput, parseClauseJson, buildPromptChunks, buildUserPrompt, getClauseReferenceDiagnostics, getClauseEvidenceDiagnostics } = require('../src/clause-extractor');

const clause = {
  type: 'LIABILITY',
  title: 'Liability cap',
  summary: 'No cap is specified.',
  quotedText: 'The customer has unlimited liability.',
  sourceChunks: [2],
};

const finding = {
  category: 'LIABILITY',
  severity: 'HIGH',
  title: 'Uncapped liability',
  description: 'The customer may face uncapped exposure.',
  evidence: 'The customer has unlimited liability.',
  sourceChunks: [2],
  relatedPolicyId: null,
};

test('strict Groq response formats require the complete backend response shapes', () => {
  const riskFormat = strictJsonResponseFormat('contract_risk_findings', RISK_RESPONSE_SCHEMA);
  const clauseFormat = strictJsonResponseFormat('contract_clauses', CLAUSE_RESPONSE_SCHEMA);
  assert.equal(riskFormat.type, 'json_schema');
  assert.equal(riskFormat.json_schema.strict, true);
  assert.equal(clauseFormat.type, 'json_schema');
  assert.equal(clauseFormat.json_schema.strict, true);
  assert.deepEqual(RISK_RESPONSE_SCHEMA.required, ['findings']);
  assert.deepEqual(RISK_RESPONSE_SCHEMA.properties.findings.items.required,
    ['category', 'severity', 'title', 'description', 'evidence', 'sourceChunks', 'relatedPolicyId']);
  assert.deepEqual(RISK_RESPONSE_SCHEMA.properties.findings.items.properties.category.enum, RISK_CATEGORIES);
  assert.deepEqual(RISK_RESPONSE_SCHEMA.properties.findings.items.properties.severity.enum, RISK_SEVERITIES);
  assert.deepEqual(RISK_RESPONSE_SCHEMA.properties.findings.items.properties.relatedPolicyId.anyOf,
    [{ type: 'string' }, { type: 'null' }]);
  assert.equal(RISK_RESPONSE_SCHEMA.properties.findings.items.properties.sourceChunks.items.type, 'integer');
  assert.deepEqual(CLAUSE_RESPONSE_SCHEMA.properties.clauses.items.properties.type.enum, CLAUSE_TYPES);
  assert.equal(CLAUSE_RESPONSE_SCHEMA.properties.clauses.items.properties.sourceChunks.items.type, 'string');
});

test('per-request strict clause schema enumerates only supplied stable reference IDs', () => {
  const ids = ['CHUNK_A1', 'CHUNK_B2'];
  const sourceSchema = createClauseResponseSchema(ids).properties.clauses.items.properties.sourceChunks;
  assert.equal(sourceSchema.type, 'array');
  assert.equal(sourceSchema.items.type, 'string');
  assert.deepEqual(sourceSchema.items.enum, ids);
  assert.throws(() => createClauseResponseSchema(['CHUNK_A1', 'CHUNK_A1']), /unique valid/);
});

test('clause schema uses only supported strict keywords and closes every object', () => {
  const allowed = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'anyOf']);
  const visit = (node) => {
    for (const key of Object.keys(node)) assert.ok(allowed.has(key), `unsupported schema keyword: ${key}`);
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, false);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort());
      Object.values(node.properties).forEach(visit);
    }
    if (node.type === 'array') visit(node.items);
    if (node.anyOf) node.anyOf.forEach(visit);
  };
  visit(CLAUSE_RESPONSE_SCHEMA);

  const request = strictJsonResponseFormat('contract_clauses', CLAUSE_RESPONSE_SCHEMA);
  assert.deepEqual(getSchemaRequestDiagnostics(GROQ_MODEL, request), {
    model: 'openai/gpt-oss-20b',
    responseFormatType: 'json_schema',
    schemaName: 'contract_clauses',
    strict: true,
    objectShapes: [
      { path: '$', properties: ['clauses'], required: ['clauses'], additionalProperties: false },
      { path: '$.clauses[]', properties: ['type', 'title', 'summary', 'quotedText', 'sourceChunks'], required: ['type', 'title', 'summary', 'quotedText', 'sourceChunks'], additionalProperties: false },
    ],
  });
});

test('representative risk responses validate, including nullable policy IDs and empty results', () => {
  assert.deepEqual(validateRiskFindings({ findings: [finding] }, [clause]), [finding]);
  assert.deepEqual(validateRiskFindings({ findings: [] }, [clause]), []);
  assert.deepEqual(parseRiskJson(JSON.stringify({ findings: [finding] })), { findings: [finding] });
});

test('malformed and incomplete risk responses fail closed before persistence', () => {
  assert.throws(() => parseRiskJson(`{"findings":[`), /malformed risk JSON/);
  assert.throws(() => validateRiskFindings({ findings: [{ ...finding, severity: 'CRITICAL' }] }, [clause]), /unsupported severity/);
  assert.throws(() => validateRiskFindings({ findings: [{ ...finding, sourceChunks: ['2'] }] }, [clause]), /invalid source chunk references/);
  assert.throws(() => validateRiskFindings({ findings: [{ ...finding, relatedPolicyId: 'not-retrieved' }] }, [clause], []), /unsupported related policy/);
  assert.throws(() => validateRiskFindings({ findings: [{ ...finding, evidence: 'not in supplied text' }] }, [clause]), /not verbatim/);
});

test('clause source references use exact stable IDs and map back to stored chunk indexes', () => {
  const promptChunks = buildPromptChunks([{ chunkIndex: 12, text: clause.quotedText }]);
  const responseClause = { ...clause, sourceChunks: [promptChunks[0].referenceId] };
  const prompt = buildUserPrompt('contract-1', promptChunks);
  assert.match(prompt, /exact referenceId values/);
  assert.match(prompt, /"referenceId":"CHUNK_M13"/);
  assert.deepEqual(validateClauseOutput({ clauses: [responseClause] }, promptChunks), [
    { ...responseClause, sourceChunks: [12] },
  ]);
  assert.deepEqual(validateClauseOutput({ clauses: [] }, []), []);
  assert.deepEqual(parseClauseJson(JSON.stringify({ clauses: [clause] })), { clauses: [clause] });
  assert.throws(() => parseClauseJson(`{"clauses":[`), /malformed clause JSON/);
  assert.throws(() => validateClauseOutput({ clauses: [{ ...clause, sourceChunks: ['CHUNK_Z99'] }] }, promptChunks), /invalid source chunk references/);
  assert.throws(() => validateClauseOutput({ clauses: [{ ...clause, sourceChunks: ['CHUNK_A1', 'CHUNK_A1'] }] }, promptChunks), /invalid source chunk references/);
  assert.throws(() => validateClauseOutput({ clauses: [{ ...clause, sourceChunks: [] }] }, promptChunks), /invalid source chunk references/);
  assert.throws(() => validateClauseOutput({ clauses: [{ ...clause, type: 'UNKNOWN' }] }, promptChunks), /unsupported type/);
});

test('unknown IDs fail closed and gaps in stored chunk indexes do not affect prompt references', () => {
  const promptChunks = buildPromptChunks([
    { chunkIndex: 20, text: 'First clause text.' },
    { chunkIndex: 40, text: 'Second clause text.' },
  ]);
  const secondClause = { ...clause, quotedText: 'Second clause text.' };
  assert.deepEqual(promptChunks.map((chunk) => chunk.referenceId), ['CHUNK_U21', 'CHUNK_O41']);
  assert.deepEqual(validateClauseOutput({ clauses: [{ ...secondClause, sourceChunks: ['CHUNK_O41'] }] }, promptChunks)[0].sourceChunks, [40]);
  assert.throws(() => validateClauseOutput({ clauses: [{ ...secondClause, sourceChunks: ['CHUNK_T20'] }] }, promptChunks), /invalid source chunk references/);
});

test('reordered chunks retain ID mappings and separate clauses may cite the same chunk', () => {
  const promptChunks = buildPromptChunks([
    { documentId: 'contract-1', chunkIndex: 9, text: 'Later stored chunk has this exact clause.' },
    { documentId: 'contract-1', chunkIndex: 3, text: 'Earlier stored chunk has different text.' },
  ]);
  const prompt = buildUserPrompt('contract-1', promptChunks);
  assert.ok(prompt.indexOf('Later stored chunk') < prompt.indexOf('Earlier stored chunk'));
  assert.deepEqual(promptChunks.map((chunk) => [chunk.referenceId, chunk.chunkIndex]), [['CHUNK_J10', 9], ['CHUNK_D4', 3]]);
  const response = { clauses: [
    { ...clause, quotedText: 'Later stored chunk has this exact clause.', sourceChunks: ['CHUNK_J10'] },
    { ...clause, title: 'Second supported clause', quotedText: 'Later stored chunk has this exact clause.', sourceChunks: ['CHUNK_J10'] },
  ] };
  assert.deepEqual(validateClauseOutput(response, promptChunks).map((item) => item.sourceChunks), [[9], [9]]);
  assert.throws(() => validateClauseOutput({ clauses: [{ ...response.clauses[0], sourceChunks: ['CHUNK_D4'] }] }, promptChunks), /not verbatim/);
});

test('summary may differ from the verbatim quote; quote validation allows whitespace normalization only', () => {
  const chunks = buildPromptChunks([
    { chunkIndex: 5, text: 'The supplier shall notify the customer within 48 hours after discovery.' },
    { chunkIndex: 11, text: 'The customer may terminate for an uncured material breach.' },
  ]);
  const response = { clauses: [{
    type: 'NOTICE',
    title: 'Security incident notice',
    summary: 'The supplier has a two day deadline to report a discovered incident.',
    quotedText: 'The supplier shall notify the customer within 48   hours after discovery.',
    sourceChunks: [chunks[0].referenceId],
  }] };
  const validated = validateClauseOutput(response, chunks);
  assert.equal(validated[0].summary, response.clauses[0].summary);
  assert.equal(validated[0].quotedText, response.clauses[0].quotedText);
  assert.deepEqual(validated[0].sourceChunks, [5]);

  assert.throws(() => validateClauseOutput({ clauses: [{
    ...response.clauses[0], quotedText: 'the supplier shall notify the customer within 48 hours after discovery.',
  }] }, chunks), /not verbatim/);
  assert.throws(() => validateClauseOutput({ clauses: [{
    ...response.clauses[0], quotedText: '   ',
  }] }, chunks), /missing or invalid text fields/);
});

test('a quote must occur wholly within one of its cited chunks', () => {
  const chunks = buildPromptChunks([
    { chunkIndex: 2, text: 'The supplier shall notify the customer.' },
    { chunkIndex: 8, text: 'Notice must be given within 48 hours.' },
  ]);
  const combinedOnly = {
    type: 'NOTICE', title: 'Notice', summary: 'A timely notice is required.',
    quotedText: 'The supplier shall notify the customer. Notice must be given within 48 hours.',
    sourceChunks: chunks.map((chunk) => chunk.referenceId),
  };
  assert.throws(() => validateClauseOutput({ clauses: [combinedOnly] }, chunks), /not verbatim/);
  assert.throws(() => validateClauseOutput({ clauses: [{
    ...combinedOnly, quotedText: 'Notice must be given within 48 hours.', sourceChunks: [chunks[0].referenceId],
  }] }, chunks), /not verbatim/);
});

test('typographic quote and dash differences recover the exact source span deterministically', () => {
  const sourceQuote = 'Provider shall provide “prompt” notice — within 30 days.';
  const chunks = buildPromptChunks([{ chunkIndex: 14, text: `Section 4. ${sourceQuote} Other terms apply.` }]);
  const parsed = { clauses: [{
    type: 'NOTICE', title: 'Notice timing', summary: 'Notice must be prompt and given within thirty days.',
    quotedText: 'Provider shall provide "prompt" notice - within 30 days.',
    sourceChunks: [chunks[0].referenceId],
  }] };
  const [validated] = validateClauseOutput(parsed, chunks);
  assert.equal(validated.quotedText, sourceQuote);
  assert.deepEqual(validated.sourceChunks, [14]);
});

test('paraphrased and fabricated quotations fail closed and produce safe diagnostics', () => {
  const sourceQuote = 'The supplier shall notify the customer within 48 hours after discovery.';
  const chunks = buildPromptChunks([{ chunkIndex: 4, text: sourceQuote }]);
  const parsed = { clauses: [{
    type: 'NOTICE', title: 'Incident notice', summary: 'The supplier has two days to report an incident.',
    quotedText: 'The supplier must tell the customer within two days of discovering an incident.',
    sourceChunks: [chunks[0].referenceId],
  }] };
  assert.throws(() => validateClauseOutput(parsed, chunks), /not verbatim/);
  const [diagnostic] = getClauseEvidenceDiagnostics(parsed, chunks);
  assert.deepEqual(diagnostic, {
    clauseIndex: 0,
    citedChunkIds: ['CHUNK_E5'],
    quotedTextLength: parsed.clauses[0].quotedText.length,
    whitespaceNormalizedMatch: false,
    typographyNormalizedMatch: false,
    mismatchReason: 'no_source_span_after_allowed_normalization',
  });
  assert.doesNotMatch(JSON.stringify(diagnostic), /two days|supplier must tell/);

  const fabricated = { clauses: [{ ...parsed.clauses[0], quotedText: 'The supplier is always liable.' }] };
  assert.throws(() => validateClauseOutput(fabricated, chunks), /not verbatim/);
});

test('failed recovery diagnostics include clause index, safe IDs, quote length, and no quote contents', () => {
  const chunks = buildPromptChunks([{ chunkIndex: 2, text: 'The customer may terminate with written notice.' }]);
  const parsed = { clauses: [{ ...clause, quotedText: 'Sensitive invented quotation.', sourceChunks: [chunks[0].referenceId] }] };
  assert.throws(() => validateClauseOutput(parsed, chunks), /not verbatim/);
  const diagnostics = getClauseEvidenceDiagnostics(parsed, chunks);
  assert.equal(diagnostics[0].clauseIndex, 0);
  assert.deepEqual(diagnostics[0].citedChunkIds, ['CHUNK_C3']);
  assert.equal(diagnostics[0].quotedTextLength, 'Sensitive invented quotation.'.length);
  assert.equal(diagnostics[0].whitespaceNormalizedMatch, false);
  assert.equal(diagnostics[0].mismatchReason, 'no_source_span_after_allowed_normalization');
  assert.doesNotMatch(JSON.stringify(diagnostics), /Sensitive invented quotation/);
});

test('reference diagnostics expose IDs only and omit arbitrary response text', () => {
  const chunks = buildPromptChunks([{ chunkIndex: 11, text: 'private synthetic clause contents' }]);
  const diagnostics = getClauseReferenceDiagnostics({ clauses: [
    { sourceChunks: ['CHUNK_L12', 'CHUNK_Z99', 'private synthetic clause contents'] },
  ] }, chunks);
  assert.deepEqual(diagnostics.allowedReferenceIds, ['CHUNK_L12']);
  assert.deepEqual(diagnostics.returnedReferenceIds, ['CHUNK_L12', 'CHUNK_Z99', '[invalid-format]']);
  assert.doesNotMatch(JSON.stringify(diagnostics), /private synthetic clause contents/);
});
