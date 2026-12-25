const {
  SYSTEM_PROMPT,
  buildUserPrompt,
  parseRiskJson,
  validateRiskFindings,
} = require('../src/risk-analyzer');
const { RISK_RESPONSE_SCHEMA } = require('../src/groq-response-schemas');
const { MAX_COMPLETION_TOKENS } = require('../src/risk.config');
const { getModel, requestRiskCompletion } = require('../src/risk-provider');

const clauses = Array.from({ length: 11 }, (_, index) => ({
  type: ['LIABILITY', 'PAYMENT', 'TERMINATION', 'CONFIDENTIALITY'][index % 4],
  title: `Synthetic clause ${index + 1}`,
  summary: `Synthetic summary describing risk area ${index + 1}.`,
  quotedText: `Synthetic contract term ${index + 1}: the supplier accepts uncapped exposure and must provide written notice within ${index + 2} business days.`,
  sourceChunks: [index * 3 + 1],
}));

const policyChunks = Array.from({ length: 13 }, (_, index) => ({
  documentId: `synthetic-policy-${index + 1}`,
  chunkIndex: index * 2,
  text: (() => {
    const base = index < 4
      ? `Synthetic company policy ${index + 1}: supplier liability should be capped at a defined contract amount and notice duties should be reviewed.`
      : `Synthetic company policy ${index + 1}: standard administrative guidance for contract review category ${index + 1}.`;
    // Keep the test payload close to the reported production request size
    // without using any real contract or policy text.
    return base.repeat(Math.ceil(900 / base.length)).slice(0, 900);
  })(),
}));

async function main() {
  const model = getModel('gemini', process.env);
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: buildUserPrompt('synthetic-contract-risk-test', clauses, policyChunks) },
  ];
  const inputCharacters = messages.reduce((sum, message) => sum + message.content.length, 0);
  try {
    const content = await requestRiskCompletion({
      provider: 'gemini',
      model,
      messages,
      schema: RISK_RESPONSE_SCHEMA,
      maxCompletionTokens: MAX_COMPLETION_TOKENS,
    });
    const findings = validateRiskFindings(
      parseRiskJson(content),
      clauses,
      [...new Set(policyChunks.map((chunk) => chunk.documentId))],
    );
    process.stdout.write(`${JSON.stringify({
      provider: 'gemini',
      model,
      request: 'synthetic 11 clauses and 13 policy chunks',
      inputCharacters,
      clauseCount: clauses.length,
      policyChunkCount: policyChunks.length,
      responseCharacters: typeof content === 'string' ? content.length : null,
      findingsCount: findings.length,
      structuredJsonParsed: true,
      existingEvidenceAndReferenceValidationPassed: true,
      policyReferencesValidated: true,
    })}\n`);
  } catch (error) {
    process.stderr.write(`${JSON.stringify({
      provider: 'gemini',
      model,
      request: 'synthetic 11 clauses and 13 policy chunks',
      inputCharacters,
      clauseCount: clauses.length,
      policyChunkCount: policyChunks.length,
      passed: false,
      errorName: error?.name || 'Error',
      status: Number.isInteger(error?.status) ? error.status : null,
      code: typeof error?.code === 'string' ? error.code : null,
      message: 'Gemini probe failed; response and provider body were omitted.',
    })}\n`);
    process.exitCode = 1;
  }
}

main();
