const test = require('node:test');
const assert = require('node:assert/strict');
const { RISK_CATEGORIES, RISK_SEVERITIES } = require('../src/risk.config');
const { CLAUSE_TYPES } = require('../src/clause.config');
const { RISK_RESPONSE_SCHEMA, CLAUSE_RESPONSE_SCHEMA, strictJsonResponseFormat } = require('../src/groq-response-schemas');
const { validateRiskFindings, parseRiskJson } = require('../src/risk-analyzer');
const { validateClauseOutput, parseClauseJson } = require('../src/clause-extractor');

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

test('representative clause responses validate, while missing and wrong-typed fields fail', () => {
  assert.deepEqual(validateClauseOutput({ clauses: [clause] }, [{ chunkIndex: 2, text: clause.text }]), [clause]);
  assert.deepEqual(validateClauseOutput({ clauses: [] }, []), []);
  assert.deepEqual(parseClauseJson(JSON.stringify({ clauses: [clause] })), { clauses: [clause] });
  assert.throws(() => parseClauseJson(`{"clauses":[`), /malformed clause JSON/);
  assert.throws(() => validateClauseOutput({ clauses: [{ ...clause, sourceChunks: ['2'] }] }, [{ chunkIndex: 2, text: clause.text }]), /invalid source chunk references/);
  assert.throws(() => validateClauseOutput({ clauses: [{ ...clause, type: 'UNKNOWN' }] }, [{ chunkIndex: 2, text: clause.text }]), /unsupported type/);
});
