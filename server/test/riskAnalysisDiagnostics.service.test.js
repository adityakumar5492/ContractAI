import assert from "node:assert/strict";
import test from "node:test";

import { getRiskAnalysisHttpError, logRiskAnalysisFailure, redact } from "../src/services/riskAnalysisDiagnostics.service.js";

test("risk diagnostics redact credentials while preserving stage and original safe error context", (t) => {
  let record;
  t.mock.method(console, "error", (message) => { record = JSON.parse(message); });
  const cause = new Error("Groq request failed: Bearer example-token gsk_abcdefghijklmnopqrstuv");
  const error = Object.assign(new Error("risk analysis wrapper", { cause }), {
    stage: "risk_analysis_pipeline",
    stagePath: ["risk_analysis_pipeline", "groq_api"],
    code: "RISK_ANALYSIS_FAILED",
  });

  logRiskAnalysisFailure({ error, stage: "ai_analysis", contractId: "contract-1" });

  assert.equal(record.event, "risk_analysis_failed");
  assert.equal(record.contractId, "contract-1");
  assert.deepEqual(record.stagePath, ["risk_analysis_pipeline", "groq_api", "ai_analysis"]);
  assert.match(record.message, /Groq request failed/);
  assert.doesNotMatch(record.message, /example-token|gsk_abcdefghijklmnopqrstuv/);
  assert.doesNotMatch(record.stack, /example-token|gsk_abcdefghijklmnopqrstuv/);
});

test("known failure codes map to safe actionable HTTP responses", () => {
  assert.deepEqual(getRiskAnalysisHttpError({ code: "GROQ_API_FAILED" }), {
    status: 502,
    message: "The AI analysis provider is temporarily unavailable.",
  });
  assert.deepEqual(getRiskAnalysisHttpError({ code: "GEMINI_API_FAILED" }), {
    status: 502,
    message: "The AI analysis provider is temporarily unavailable.",
  });
  assert.deepEqual(getRiskAnalysisHttpError({ code: "RISK_RESPONSE_INVALID" }), {
    status: 502,
    message: "The AI provider returned an invalid analysis response.",
  });
  assert.deepEqual(getRiskAnalysisHttpError({ code: "POLICY_INDEX_INCOMPLETE" }), {
    status: 503,
    message: "One or more active company policies need re-indexing before analysis.",
  });
  assert.match(redact("api_key=some-secret-value"), /api_key=\[REDACTED\]/);
});

test("Groq JSON validation logs metadata without failed_generation content", (t) => {
  let record;
  t.mock.method(console, "error", (message) => { record = JSON.parse(message); });
  const cause = Object.assign(new Error("400 Failed to validate JSON; failed_generation: confidential clause"), {
    status: 400,
    error: {
      code: "json_validate_failed",
      message: "Failed to validate JSON. Please adjust your prompt.",
      failed_generation: "confidential clause evidence and output",
    },
  });
  const error = Object.assign(new Error("Groq request failed", { cause }), {
    code: "RISK_ANALYSIS_FAILED",
    stagePath: ["risk_analysis_pipeline", "groq_api"],
  });

  logRiskAnalysisFailure({ error, stage: "ai_analysis", contractId: "contract-2" });

  assert.equal(record.providerCode, "json_validate_failed");
  assert.equal(record.failedGenerationPresent, true);
  assert.doesNotMatch(JSON.stringify(record), /confidential clause|evidence and output/);
  assert.match(record.message, /Groq rejected generated JSON/);
});

test("Groq SDK JSON error embedded in message is safely decoded for diagnostics", (t) => {
  let record;
  t.mock.method(console, "error", (message) => { record = JSON.parse(message); });
  const groqError = Object.assign(new Error('400 {"error":{"message":"Failed to validate JSON. Please adjust your prompt.","type":"invalid_request_error","code":"json_validate_failed","failed_generation":""}}'), {
    status: 400,
  });
  const failure = Object.assign(new Error("Groq risk request failed", { cause: groqError }), {
    code: "GROQ_API_FAILED",
    requestDiagnostics: {
      model: "openai/gpt-oss-20b",
      schemaName: "contract_risk_findings",
      settings: { maxCompletionTokens: 3000, reasoningEffort: "not sent (model default)" },
    },
  });

  logRiskAnalysisFailure({ error: failure, stage: "groq_api", contractId: "contract-json-error" });

  assert.equal(record.providerCode, "json_validate_failed");
  assert.equal(record.failedGenerationFieldPresent, true);
  assert.equal(record.failedGenerationPresent, false);
  assert.equal(record.failedGenerationCharacters, 0);
  assert.equal(record.responseMetadata.status, 400);
  assert.equal(record.responseMetadata.type, "invalid_request_error");
  assert.match(record.message, /Groq rejected generated JSON/);
  assert.doesNotMatch(JSON.stringify(record), /failed_generation/);
});

test("Groq failure logs safe outgoing schema and response diagnostics", (t) => {
  let record;
  t.mock.method(console, "error", (message) => { record = JSON.parse(message); });
  const requestFailure = Object.assign(new Error("Groq clause request failed"), {
    requestDiagnostics: {
      model: "openai/gpt-oss-20b",
      responseFormatType: "json_schema",
      schemaName: "contract_clauses",
      strict: true,
      objectShapes: [{ path: "$", properties: ["clauses"], required: ["clauses"], additionalProperties: false }],
    },
    cause: Object.assign(new Error("Groq rejected response"), {
      status: 400,
      error: { code: null, type: "invalid_request_error", schema_code: "json_validate_failed", failed_generation: null },
    }),
  });
  const wrapper = Object.assign(new Error("analysis failed", { cause: requestFailure }), {
    stagePath: ["risk_analysis_pipeline", "groq_api"],
  });

  logRiskAnalysisFailure({ error: wrapper, stage: "ai_analysis", contractId: "contract-3" });

  assert.equal(record.requestDiagnostics.model, "openai/gpt-oss-20b");
  assert.equal(record.requestDiagnostics.schemaName, "contract_clauses");
  assert.equal(record.requestDiagnostics.strict, true);
  assert.equal(record.responseMetadata.status, 400);
  assert.equal(record.responseMetadata.schemaCode, "json_validate_failed");
  assert.doesNotMatch(JSON.stringify(record), /contract contents|failed_generation:/i);
});

test("invalid clause source references log only safe returned and allowed IDs", (t) => {
  let record;
  t.mock.method(console, "error", (message) => { record = JSON.parse(message); });
  const failure = Object.assign(new Error("invalid clause source references"), {
    code: "GROQ_RESPONSE_INVALID",
    referenceDiagnostics: {
      allowedReferenceIds: ["CHUNK_A1", "CHUNK_B2"],
      returnedReferenceIds: ["CHUNK_A1", "CHUNK_Z99", "confidential contract text"],
      returnedReferenceCount: 3,
      truncated: false,
    },
  });

  logRiskAnalysisFailure({ error: failure, stage: "groq_response_validation", contractId: "contract-4" });

  assert.deepEqual(record.referenceDiagnostics, {
    allowedReferenceIds: ["CHUNK_A1", "CHUNK_B2"],
    returnedReferenceIds: ["CHUNK_A1", "CHUNK_Z99", "[invalid-format]"],
    returnedReferenceCount: 3,
    truncated: false,
  });
  assert.doesNotMatch(JSON.stringify(record), /confidential contract text/);
});

test("clause evidence failures log safe mismatch diagnostics without quoted contents", (t) => {
  let record;
  t.mock.method(console, "error", (message) => { record = JSON.parse(message); });
  const failure = Object.assign(new Error("invalid clause evidence"), {
    code: "GROQ_RESPONSE_INVALID",
    evidenceDiagnostics: [{
      clauseIndex: 3,
      citedChunkIds: ["CHUNK_D4", "arbitrary contract text"],
      quotedTextLength: 72,
      whitespaceNormalizedMatch: false,
      typographyNormalizedMatch: false,
      mismatchReason: "no_source_span_after_allowed_normalization",
    }],
  });

  logRiskAnalysisFailure({ error: failure, stage: "groq_response_validation", contractId: "contract-5" });

  assert.deepEqual(record.evidenceDiagnostics, [{
    clauseIndex: 3,
    citedChunkIds: ["CHUNK_D4", "[invalid-format]"],
    quotedTextLength: 72,
    whitespaceNormalizedMatch: false,
    typographyNormalizedMatch: false,
    mismatchReason: "no_source_span_after_allowed_normalization",
  }]);
  assert.doesNotMatch(JSON.stringify(record), /arbitrary contract text/);
});
