const test = require('node:test');
const assert = require('node:assert/strict');
const { RISK_CATEGORIES, RISK_SEVERITIES } = require('../src/risk.config');
const { CLAUSE_TYPES } = require('../src/clause.config');
const { RISK_RESPONSE_SCHEMA, CLAUSE_RESPONSE_SCHEMA, strictJsonResponseFormat, getSchemaRequestDiagnostics } = require('../src/groq-response-schemas');
const { GROQ_MODEL } = require('../src/rag.config');
const { validateRiskFindings, parseRiskJson } = require('../src/risk-analyzer');
const { validateClauseOutput, parseClauseJson, buildPromptChunks, buildUserPrompt } = require('../src/clause-extractor');

const clause = {
  type: 'LIABILITY',
  title: 'Liability cap',
  summary: 'No cap is specified.',
  text: 'The customer has unlimited liability.',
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
      { path: '$.clauses[]', properties: ['type', 'title', 'summary', 'text', 'sourceChunks'], required: ['type', 'title', 'summary', 'text', 'sourceChunks'], additionalProperties: false },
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

test('clause source references are zero-based prompt positions and map back to stored chunk indexes', () => {
  const responseClause = { ...clause, sourceChunks: [0] };
  const promptChunks = buildPromptChunks([{ chunkIndex: 12, text: clause.text }]);
  const prompt = buildUserPrompt('contract-1', promptChunks);
  assert.match(prompt, /zero-based referenceIndex/);
  assert.match(prompt, /"referenceIndex":0/);
  assert.deepEqual(validateClauseOutput({ clauses: [responseClause] }, promptChunks), [
    { ...responseClause, sourceChunks: [12] },
  ]);
  assert.deepEqual(validateClauseOutput({ clauses: [] }, []), []);
  assert.deepEqual(parseClauseJson(JSON.stringify({ clauses: [clause] })), { clauses: [clause] });
  assert.throws(() => parseClauseJson(`{"clauses":[`), /malformed clause JSON/);
  assert.throws(() => validateClauseOutput({ clauses: [{ ...clause, sourceChunks: ['0'] }] }, promptChunks), /invalid source chunk references/);
  assert.throws(() => validateClauseOutput({ clauses: [{ ...clause, type: 'UNKNOWN' }] }, promptChunks), /unsupported type/);
});

test('one-based and out-of-range references fail closed without substituting another chunk', () => {
  const promptChunks = buildPromptChunks([
    { chunkIndex: 20, text: 'First clause text.' },
    { chunkIndex: 40, text: 'Second clause text.' },
  ]);
  const secondClause = { ...clause, text: 'Second clause text.' };
  assert.deepEqual(validateClauseOutput({ clauses: [{ ...secondClause, sourceChunks: [1] }] }, promptChunks)[0].sourceChunks, [40]);
  // In a two-item list, [2] is a common one-based reference to item two. It is
  // outside the canonical zero-based range and must be rejected.
  assert.throws(() => validateClauseOutput({ clauses: [{ ...secondClause, sourceChunks: [2] }] }, promptChunks), /invalid source chunk references/);
  assert.throws(() => validateClauseOutput({ clauses: [{ ...secondClause, sourceChunks: [99] }] }, promptChunks), /invalid source chunk references/);
});

test('prompt-order references preserve stable stored indexes when chunks are reordered', () => {
  const promptChunks = buildPromptChunks([
    { documentId: 'contract-1', chunkIndex: 9, text: 'Later stored chunk has this exact clause.' },
    { documentId: 'contract-1', chunkIndex: 3, text: 'Earlier stored chunk has different text.' },
  ]);
  const prompt = buildUserPrompt('contract-1', promptChunks);
  assert.ok(prompt.indexOf('Later stored chunk') < prompt.indexOf('Earlier stored chunk'));
  const response = { clauses: [{ ...clause, text: 'Later stored chunk has this exact clause.', sourceChunks: [0] }] };
  assert.deepEqual(validateClauseOutput(response, promptChunks)[0].sourceChunks, [9]);
  assert.throws(() => validateClauseOutput({ clauses: [{ ...response.clauses[0], sourceChunks: [1] }] }, promptChunks), /not verbatim/);
});
