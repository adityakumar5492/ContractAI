const test = require('node:test');
const assert = require('node:assert/strict');
const { buildUserPrompt, validateRiskFindings } = require('../src/risk-analyzer');
const { ensureActivePoliciesIndexed } = require('../src/clause-extractor');

const clause = { type: 'LIABILITY', title: 'Liability', summary: 'Cap missing',
  quotedText: 'The customer has unlimited liability.', sourceChunks: [1] };

test('risk prompt includes retrieved policy excerpts and asks for supported policy association', () => {
  const prompt = buildUserPrompt('contract-1', [clause], [
    { documentId: 'policy-1', chunkIndex: 3, text: 'Liability must be capped at fees paid.' },
  ]);
  assert.match(prompt, /policy-1/);
  assert.match(prompt, /Liability must be capped/);
  assert.match(prompt, /directly addresses/);
});

test('policy association is accepted only for a retrieved policy ID', () => {
  const finding = { category: 'LIABILITY', severity: 'HIGH', title: 'Uncapped liability',
    description: 'Review the uncapped exposure.', evidence: 'The customer has unlimited liability.',
    sourceChunks: [1], relatedPolicyId: 'policy-1' };
  assert.equal(validateRiskFindings({ findings: [finding] }, [clause], ['policy-1'])[0].relatedPolicyId, 'policy-1');
  assert.throws(() => validateRiskFindings({ findings: [finding] }, [clause], []), /unsupported related policy/);
});

test('risk evidence is grounded only against quotedText, never the generated summary', () => {
  const summaryEvidence = { category: 'LIABILITY', severity: 'HIGH', title: 'Uncapped liability',
    description: 'Review the exposure.', evidence: clause.summary,
    sourceChunks: [1], relatedPolicyId: null };
  assert.throws(() => validateRiskFindings({ findings: [summaryEvidence] }, [clause]), /not verbatim/);
});

test('risk analysis refuses to proceed when an active company policy is not indexed', async () => {
  let params;
  const db = { async query(sql, values) {
    assert.match(sql, /p\.company_id = \$1 AND p\.is_active = TRUE/);
    assert.match(sql, /dc\.document_type = 'policy'/);
    params = values;
    return { rows: [{ active_count: 2, indexed_count: 1 }] };
  } };

  await assert.rejects(ensureActivePoliciesIndexed(db, 'company-a'), /active company policies are not indexed/);
  assert.deepEqual(params, ['company-a']);
});

test('companies with no active policies pass the indexing coverage check', async () => {
  const db = { async query() { return { rows: [{ active_count: 0, indexed_count: 0 }] }; } };
  await assert.doesNotReject(ensureActivePoliciesIndexed(db, 'company-a'));
});
