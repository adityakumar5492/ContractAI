import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pool from "../config/db.js";

const serverDirectory = path.dirname(fileURLToPath(import.meta.url));
const aiDirectory = path.resolve(serverDirectory, "../../../ai");

const aiRequire = createRequire(path.join(aiDirectory, "package.json"));
const { ingestContractDocument: ingest } = aiRequire("./src/document-ingestion.js");

async function ingestContractDocument(input, options) {
  const db = options.db || await pool.connect();
  const ownsClient = !options.db;
  try {
    if (ownsClient) await db.query("BEGIN");
    const result = await ingest(input, { ...options, db });
    if (ownsClient) await db.query("COMMIT");
    return result;
  } catch (error) {
    if (ownsClient) await db.query("ROLLBACK");
    throw error;
  } finally { if (ownsClient) db.release(); }
}

export default { ingestContractDocument };
