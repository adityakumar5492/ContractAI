import pool from "../config/db.js";
import supabase from "../config/supabase.js";
import aiIngestionService from "../services/aiIngestion.service.js";

export const reindexCompanyDocuments = async (req, res, next) => {
  try {
    const rows = await pool.query(`
      SELECT d.id AS document_id, d.file_key, 'contract' AS document_type
      FROM contract_documents d JOIN contracts c ON c.id=d.contract_id WHERE c.company_id=$1
      UNION ALL
      SELECT p.id, p.file_key, 'policy' FROM policies p WHERE p.company_id=$1
      ORDER BY document_type, document_id`, [req.companyId]);
    const indexed = [];
    const failed = [];
    for (const row of rows.rows) {
      try {
        if (!row.file_key) throw new Error("source file reference unavailable");
        const { data, error } = await supabase.storage.from("contractai-documents").download(row.file_key);
        if (error || !data) throw new Error("source file unavailable in Supabase Storage");
        await aiIngestionService.ingestContractDocument(Buffer.from(await data.arrayBuffer()), {
          documentId: row.document_id, companyId: req.companyId, documentType: row.document_type,
        });
        indexed.push({ documentId: row.document_id, documentType: row.document_type });
      } catch (error) {
        failed.push({ documentId: row.document_id, documentType: row.document_type,
          reason: ["source file reference unavailable", "source file unavailable in Supabase Storage"].includes(error?.message)
            ? error.message
            : "document extraction, embedding, or database indexing failed" });
      }
    }
    return res.status(200).json({ success: failed.length === 0, indexedCount: indexed.length,
      failedCount: failed.length, indexed, failed });
  } catch (error) { return next(error); }
};
