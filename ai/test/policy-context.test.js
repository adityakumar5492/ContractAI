const test = require('node:test');
const assert = require('node:assert/strict');
const { buildUserPrompt, validateRiskFindings } = require('../src/risk-analyzer');

const clause = { type: 'LIABILITY', title: 'Liability', summary: 'Cap missing',
  text: 'The customer has unlimited liability.', sourceChunks: [1] };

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
