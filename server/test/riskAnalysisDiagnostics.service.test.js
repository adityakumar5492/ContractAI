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
  assert.deepEqual(getRiskAnalysisHttpError({ code: "POLICY_INDEX_INCOMPLETE" }), {
    status: 503,
    message: "One or more active company policies need re-indexing before analysis.",
  });
  assert.match(redact("api_key=some-secret-value"), /api_key=\[REDACTED\]/);
});
