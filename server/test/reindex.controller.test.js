import assert from "node:assert/strict";
import test from "node:test";

import pool from "../src/config/db.js";
import supabase from "../src/config/supabase.js";
import aiIngestionService from "../src/services/aiIngestion.service.js";
import { reindexCompanyDocuments } from "../src/controllers/reindex.controller.js";

const makeResponse = () => ({
  statusCode: 200,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

test("company reindex indexes contract and policy files and reports missing source files", async (t) => {
  let query;
  t.mock.method(pool, "query", async (sql, params) => {
    query = { sql, params };
    return { rows: [
      { document_id: "contract-document", file_key: "contract.pdf", document_type: "contract" },
      { document_id: "policy-document", file_key: "policy.pdf", document_type: "policy" },
      { document_id: "missing-policy", file_key: null, document_type: "policy" },
    ] };
  });
  t.mock.method(supabase.storage, "from", () => ({
    download: async (key) => ({ data: new Blob([key]), error: null }),
  }));
  const ingested = [];
  t.mock.method(aiIngestionService, "ingestContractDocument", async (_buffer, options) => {
    ingested.push(options);
  });

  const response = makeResponse();
  await reindexCompanyDocuments({ companyId: "derived-company-id" }, response, (error) => { throw error; });

  assert.deepEqual(query.params, ["derived-company-id"]);
  assert.match(query.sql, /FROM policies p WHERE p\.company_id=\$1/);
  assert.deepEqual(ingested.map(({ documentId, documentType, companyId }) => ({ documentId, documentType, companyId })), [
    { documentId: "contract-document", documentType: "contract", companyId: "derived-company-id" },
    { documentId: "policy-document", documentType: "policy", companyId: "derived-company-id" },
  ]);
  assert.equal(response.body.indexedCount, 2);
  assert.deepEqual(response.body.failed, [{
    documentId: "missing-policy",
    documentType: "policy",
    reason: "source file reference unavailable",
  }]);
});
