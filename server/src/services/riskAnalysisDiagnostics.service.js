const redact = (value) => {
  let safe = String(value ?? "");
  const secretValues = [
    process.env.GROQ_API_KEY,
    process.env.DATABASE_URL,
    process.env.SUPABASE_SECRET_KEY,
    process.env.CLERK_SECRET_KEY,
  ].filter((secret) => typeof secret === "string" && secret.length > 0);
  for (const secret of secretValues) safe = safe.split(secret).join("[REDACTED]");
  return safe
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [REDACTED]")
    .replace(/\b(?:gsk|sk)[-_][A-Za-z0-9_-]{12,}\b/gi, "[REDACTED_KEY]")
    .replace(/((?:api[_-]?key|secret|token|password)\s*[:=]\s*["']?)[^\s,;"']+/gi, "$1[REDACTED]")
    .replace(/(postgres(?:ql)?:\/\/)[^:/\s]+:[^@\s]+@/gi, "$1[REDACTED]@")
    .slice(0, 1200);
};

const getCauseChain = (error) => {
  const chain = [];
  let current = error;
  while (current && chain.length < 6) {
    chain.push(current);
    current = current.cause;
  }
  return chain;
};

const getProviderError = (error) => {
  if (error?.error && typeof error.error === "object") return error.error;
  if (typeof error?.message !== "string") return error;
  const jsonStart = error.message.indexOf("{");
  if (jsonStart < 0) return error;
  try {
    const parsed = JSON.parse(error.message.slice(jsonStart));
    return parsed?.error && typeof parsed.error === "object" ? parsed.error : error;
  } catch {
    return error;
  }
};

const sanitizeReferenceDiagnostics = (diagnostics) => {
  if (!diagnostics || typeof diagnostics !== "object") return null;
  const safeId = (value) => typeof value === "string" && /^CHUNK_[A-Z]+\d{1,3}$/.test(value)
    ? value : "[invalid-format]";
  return {
    allowedReferenceIds: Array.isArray(diagnostics.allowedReferenceIds)
      ? diagnostics.allowedReferenceIds.slice(0, 48).map(safeId) : [],
    returnedReferenceIds: Array.isArray(diagnostics.returnedReferenceIds)
      ? diagnostics.returnedReferenceIds.slice(0, 1152).map(safeId) : [],
    returnedReferenceCount: Number.isInteger(diagnostics.returnedReferenceCount)
      ? Math.max(0, diagnostics.returnedReferenceCount) : 0,
    truncated: diagnostics.truncated === true,
  };
};

const sanitizeEvidenceDiagnostics = (diagnostics) => {
  if (!Array.isArray(diagnostics)) return null;
  const allowedReasons = new Set([
    "empty_quote",
    "invalid_clause_fields",
    "empty_source_references",
    "duplicate_source_references",
    "unknown_source_reference",
    "invalid_source_references",
    "no_source_span_after_allowed_normalization",
  ]);
  return diagnostics.slice(0, 48).map((item) => ({
    clauseIndex: Number.isInteger(item?.clauseIndex) && item.clauseIndex >= 0 ? item.clauseIndex : null,
    citedChunkIds: Array.isArray(item?.citedChunkIds)
      ? item.citedChunkIds.slice(0, 48).map((id) => typeof id === "string" && /^CHUNK_[A-Z]+\d{1,3}$/.test(id)
        ? id : "[invalid-format]") : [],
    quotedTextLength: Number.isInteger(item?.quotedTextLength) && item.quotedTextLength >= 0
      ? Math.min(item.quotedTextLength, 24000) : 0,
    whitespaceNormalizedMatch: item?.whitespaceNormalizedMatch === true,
    typographyNormalizedMatch: item?.typographyNormalizedMatch === true,
    mismatchReason: allowedReasons.has(item?.mismatchReason) ? item.mismatchReason : null,
  }));
};

export const logRiskAnalysisFailure = ({ error, stage, contractId }) => {
  const chain = getCauseChain(error);
  const root = chain.at(-1) || error;
  const providerError = getProviderError(root);
  const providerCode = providerError?.code || root?.code || null;
  const requestDiagnostics = chain.map((item) => item?.requestDiagnostics).find(Boolean) || null;
  const referenceDiagnostics = chain.map((item) => item?.referenceDiagnostics).find(Boolean) || null;
  const evidenceDiagnostics = chain.map((item) => item?.evidenceDiagnostics).find(Boolean) || null;
  const failedGenerationFieldPresent = Boolean(
    providerError && Object.prototype.hasOwnProperty.call(providerError, "failed_generation"),
  );
  const failedGenerationCharacters = typeof providerError?.failed_generation === "string"
    ? providerError.failed_generation.length : null;
  const isGroqJsonValidationFailure = providerCode === "json_validate_failed";
  const stagePath = [...new Set([
    ...(Array.isArray(error?.stagePath) ? error.stagePath : []),
    ...chain.map((item) => item?.stage).filter(Boolean),
    stage,
  ].filter(Boolean))];
  const record = {
    event: "risk_analysis_failed",
    contractId,
    stage: stagePath[0] || "risk_analysis",
    stagePath,
    code: error?.code || root?.code || "UNCLASSIFIED_FAILURE",
    providerCode,
    failedGenerationFieldPresent,
    failedGenerationPresent: failedGenerationCharacters !== null && failedGenerationCharacters > 0,
    failedGenerationCharacters,
    requestDiagnostics,
    referenceDiagnostics: sanitizeReferenceDiagnostics(referenceDiagnostics),
    evidenceDiagnostics: sanitizeEvidenceDiagnostics(evidenceDiagnostics),
    responseMetadata: {
      status: root?.status ?? null,
      type: providerError?.type ?? null,
      code: providerError?.code ?? null,
      param: providerError?.param ?? null,
      schemaCode: providerError?.schema_code ?? null,
      schemaKind: providerError?.schema_kind ?? null,
      schemaPath: providerError?.schema_path ?? null,
      schemaPathSegments: Array.isArray(providerError?.schema_path_segments)
        ? providerError.schema_path_segments : null,
    },
    errorName: root?.name || "Error",
    message: isGroqJsonValidationFailure
      ? "Groq rejected generated JSON (json_validate_failed)."
      : redact(root?.message || error?.message || "Unknown error"),
    // A provider stack's first line can repeat failed_generation. Keep frames only.
    stack: redact(root?.stack || error?.stack || "").split("\n").slice(isGroqJsonValidationFailure ? 1 : 0, 12).join("\n"),
  };
  console.error(JSON.stringify(record));
};

const STATUS_BY_CODE = {
  CONTRACT_VECTOR_LOOKUP_FAILED: [503, "Contract vector search is temporarily unavailable."],
  CONTRACT_VECTORS_MISSING: [503, "Contract indexing is incomplete. Re-index the contract and try again."],
  POLICY_VECTOR_LOOKUP_FAILED: [503, "Company policy context is temporarily unavailable."],
  POLICY_INDEX_INCOMPLETE: [503, "One or more active company policies need re-indexing before analysis."],
  COMPANY_SCOPE_RETRIEVAL_FAILED: [503, "Company-scoped retrieval is temporarily unavailable."],
  PGVECTOR_QUERY_FAILED: [503, "PostgreSQL vector search is temporarily unavailable."],
  EMBEDDING_FAILED: [503, "The embedding service is temporarily unavailable."],
  GROQ_API_FAILED: [502, "The AI analysis provider is temporarily unavailable."],
  GROQ_CONFIGURATION_FAILED: [503, "AI analysis is not configured on the server."],
  GROQ_RESPONSE_INVALID: [502, "The AI provider returned an invalid analysis response."],
  GEMINI_API_FAILED: [502, "The AI analysis provider is temporarily unavailable."],
  RISK_PROVIDER_CONFIGURATION_FAILED: [503, "AI analysis is not configured on the server."],
  RISK_RESPONSE_INVALID: [502, "The AI provider returned an invalid analysis response."],
  DATABASE_QUERY_FAILED: [503, "The database is temporarily unavailable."],
  DATABASE_PERSISTENCE_FAILED: [503, "Risk analysis could not be saved. Please try again."],
};

export const getRiskAnalysisHttpError = (error, fallback = "Risk analysis is temporarily unavailable. Please try again later.") => {
  const chain = getCauseChain(error);
  const knownCode = chain.map((item) => item?.code).find((code) => STATUS_BY_CODE[code]);
  const [status, message] = STATUS_BY_CODE[knownCode] || [503, fallback];
  return { status, message };
};

export { redact };
