import pool from "../config/db.js";
import aiRiskAnalysisService from "../services/aiRiskAnalysis.service.js";
import { getRiskAnalysisHttpError, logRiskAnalysisFailure } from "../services/riskAnalysisDiagnostics.service.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RISK_CATEGORIES = new Set([
  "TERMINATION", "PAYMENT", "LIABILITY", "INDEMNIFICATION", "CONFIDENTIALITY",
  "INTELLECTUAL_PROPERTY", "DATA_PROTECTION", "WARRANTIES", "RENEWAL",
  "GOVERNING_LAW", "DISPUTE_RESOLUTION", "NON_COMPETE", "NON_SOLICITATION",
  "ASSIGNMENT", "COMPLIANCE", "FORCE_MAJEURE", "INSURANCE", "NOTICE", "OTHER",
]);
const RISK_SEVERITIES = new Set(["HIGH", "MEDIUM", "LOW"]);

const isValidFinding = (finding) =>
  finding && typeof finding === "object" && !Array.isArray(finding) &&
  RISK_CATEGORIES.has(finding.category) && RISK_SEVERITIES.has(finding.severity) &&
  typeof finding.title === "string" && finding.title.trim().length > 0 &&
  finding.title.trim().length <= 255 &&
  typeof finding.description === "string" && finding.description.trim().length > 0 &&
  typeof finding.evidence === "string" && finding.evidence.trim().length > 0 &&
  Array.isArray(finding.sourceChunks) && finding.sourceChunks.length > 0 &&
  finding.sourceChunks.every((chunk) => Number.isInteger(chunk) && chunk >= 0) &&
  (finding.relatedPolicyId == null || UUID_PATTERN.test(finding.relatedPolicyId));

const calculateRiskSummary = (findings) => {
  if (findings.length === 0) return { riskScore: 0, riskLevel: "LOW" };
  const weights = { HIGH: 100, MEDIUM: 60, LOW: 25 };
  const riskScore = Math.round(
    findings.reduce((total, finding) => total + weights[finding.risk_level], 0) / findings.length,
  );
  return {
    riskScore,
    riskLevel: riskScore >= 75 ? "HIGH" : riskScore >= 45 ? "MEDIUM" : "LOW",
  };
};

const findCompanyContractDocument = async (queryable, { contractId, companyId, userId, userRole, lock = false }) => {
  const reviewerFilter = userRole === "REVIEWER" ? "AND c.assigned_reviewer_id = $3" : "";
  const params = userRole === "REVIEWER"
    ? [contractId, companyId, userId]
    : [contractId, companyId];
  const lockClause = lock ? "FOR UPDATE OF c, d" : "";

  const result = await queryable.query(
    `
      SELECT c.id AS contract_id, c.company_id, c.contract_name,
             d.id AS document_id, r.id AS review_id
      FROM contracts c
      JOIN contract_documents d ON d.contract_id = c.id
      LEFT JOIN reviews r ON r.contract_id = c.id
      WHERE c.id = $1
        AND c.company_id = $2
        AND d.id = (
          SELECT cd.id
          FROM contract_documents cd
          WHERE cd.contract_id = c.id
          ORDER BY cd.created_at DESC
          LIMIT 1
        )
        ${reviewerFilter}
      ${lockClause}
      LIMIT 1
    `,
    params,
  );
  return result.rows[0] ?? null;
};

export const analyzeAndPersistContractRisks = async (req, res, next) => {
  const { id: contractId } = req.params;
  if (!UUID_PATTERN.test(contractId ?? "")) {
    return res.status(404).json({ success: false, message: "Contract not found" });
  }

  let ownership;
  try {
    ownership = await findCompanyContractDocument(pool, {
      contractId,
      companyId: req.companyId,
      userId: req.userId,
      userRole: req.userRole,
    });
  } catch (error) {
    const failure = Object.assign(new Error("Company-scoped contract lookup failed.", { cause: error }), {
      stage: "company_scoped_retrieval",
      stagePath: ["company_scoped_retrieval"],
      code: "DATABASE_QUERY_FAILED",
    });
    logRiskAnalysisFailure({ error: failure, stage: "company_scoped_retrieval", contractId });
    const result = getRiskAnalysisHttpError(failure);
    return res.status(result.status).json({ success: false, message: result.message });
  }

  if (!ownership) {
    return res.status(404).json({ success: false, message: "Contract or document not found" });
  }

  let client;
  let transactionStarted = false;
  let advisoryLockAcquired = false;
  let stage = "analysis_lock";
  try {
    client = await pool.connect();
    const lockResult = await client.query(
      "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked",
      [contractId],
    );
    if (!lockResult.rows[0]?.locked) {
      return res.status(409).json({ success: false, message: "Risk analysis is already running for this contract." });
    }
    advisoryLockAcquired = true;

    stage = "ai_analysis";
    const analysis = await aiRiskAnalysisService.analyzeContractRisks(ownership.document_id, { companyId: req.companyId });

    if (!analysis || analysis.documentId !== ownership.document_id || !Array.isArray(analysis.findings) ||
        analysis.findings.length > 40 ||
        analysis.findings.some((finding) => !isValidFinding(finding))) {
      const failure = Object.assign(new Error("AI analysis returned invalid finding data."), {
        stage: "risk_response_validation",
        stagePath: ["risk_response_validation"],
        code: "RISK_RESPONSE_INVALID",
      });
      logRiskAnalysisFailure({ error: failure, stage: "risk_response_validation", contractId });
      return res.status(502).json({
        success: false,
        message: "Risk analysis returned invalid findings. No findings were saved.",
      });
    }

    stage = "database_persistence";
    await client.query("BEGIN");
    transactionStarted = true;

    // Re-check and lock the company-scoped contract/document after the external
    // AI call, preventing ownership or document changes from racing persistence.
    const current = await findCompanyContractDocument(client, {
      contractId,
      companyId: req.companyId,
      userId: req.userId,
      userRole: req.userRole,
      lock: true,
    });
    if (!current || current.document_id !== ownership.document_id) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      return res.status(404).json({ success: false, message: "Contract or document not found" });
    }

    const savedFindings = [];
    for (const finding of analysis.findings) {
      // The existing schema has no category column. Prefixing the reason keeps
      // the AI category alongside the existing descriptive text without
      // misusing the document section or recommendation fields.
      const reason = `[${finding.category}] ${finding.description.trim()}`;
      const insertResult = await client.query(
        `
          INSERT INTO risk_findings (
            contract_id, review_id, risk_level, title, reason, evidence, related_policy_id, status
          )
          SELECT $1, $2, $3::risk_level, $4::varchar(255), $5, $6, p.id, 'PENDING'::finding_status
          FROM (SELECT 1) seed
          LEFT JOIN policies p ON p.id = $7 AND p.company_id = $8
          WHERE NOT EXISTS (
            SELECT 1
            FROM risk_findings existing
            WHERE existing.contract_id = $1
              AND existing.risk_level = $3::risk_level
              AND existing.title = $4::varchar(255)
              AND existing.reason = $5
              AND existing.evidence = $6
          )
          RETURNING id, contract_id, review_id, risk_level, title, reason,
                    evidence, status, created_at, updated_at
        `,
        [
          contractId,
          current.review_id,
          finding.severity,
          finding.title.trim(),
          reason,
          finding.evidence.trim(),
          finding.relatedPolicyId || null,
          req.companyId,
        ],
      );
      if (insertResult.rows[0]) savedFindings.push(insertResult.rows[0]);
    }

    const persistedFindings = await client.query(
      "SELECT risk_level FROM risk_findings WHERE contract_id = $1",
      [contractId],
    );
    const riskSummary = calculateRiskSummary(persistedFindings.rows);
    const updatedContract = await client.query(
      `UPDATE contracts
       SET risk_score = $1, risk_level = $2::risk_level,
           status = CASE
             WHEN status IN ('UPLOADED', 'ANALYZING') THEN 'AI_ANALYZED'::contract_status
             ELSE status
           END,
           updated_at = NOW()
       WHERE id = $3 AND company_id = $4
       RETURNING status`,
      [riskSummary.riskScore, riskSummary.riskLevel, contractId, req.companyId],
    );
    if (!updatedContract.rows[0]) throw new Error("Contract was not found in the authenticated company.");

    await client.query(
      `
        INSERT INTO audit_logs (
          company_id, user_id, contract_id, action, description, metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6)
      `,
      [
        req.companyId,
        req.userId,
        contractId,
        "CONTRACT_RISKS_ANALYZED",
        `Risk analysis findings were persisted for "${current.contract_name}"`,
        JSON.stringify({
          contractId,
          documentId: current.document_id,
          findingCount: analysis.findings.length,
          insertedCount: savedFindings.length,
        }),
      ],
    );

    await client.query("COMMIT");
    transactionStarted = false;
    return res.status(200).json({
      success: true,
      contractId,
      documentId: current.document_id,
      findingCount: analysis.findings.length,
      insertedCount: savedFindings.length,
      riskScore: riskSummary.riskScore,
      riskLevel: riskSummary.riskLevel,
      status: updatedContract.rows[0].status,
      findings: analysis.findings,
    });
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        logRiskAnalysisFailure({ error: rollbackError, stage: "database_rollback", contractId });
      }
    }
    const failure = error?.stage ? error : Object.assign(
      new Error(`Risk analysis failed during ${stage}.`, { cause: error }),
      {
        stage,
        stagePath: [stage],
        code: stage === "database_persistence"
          ? "DATABASE_PERSISTENCE_FAILED"
          : stage === "ai_analysis" ? "RISK_ANALYSIS_FAILED" : "DATABASE_QUERY_FAILED",
      },
    );
    logRiskAnalysisFailure({ error: failure, stage, contractId });
    const result = getRiskAnalysisHttpError(failure);
    return res.status(result.status).json({ success: false, message: result.message });
  } finally {
    if (client) {
      let destroyClient = false;
      if (advisoryLockAcquired) {
        try {
          await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [contractId]);
        } catch {
          destroyClient = true;
        }
      }
      client.release(destroyClient);
    }
  }
};

export { calculateRiskSummary, isValidFinding };
