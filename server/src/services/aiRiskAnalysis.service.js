import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pool from "../config/db.js";

const serverDirectory = path.dirname(fileURLToPath(import.meta.url));
const aiDirectory = path.resolve(serverDirectory, "../../../ai");

// Production can provide AI credentials in the server environment. For local
// development, load only the settings required by the existing AI modules.
if (!process.env.GROQ_API_KEY) {
  try {
    const { readFileSync } = await import("node:fs");
    const dotenv = await import("dotenv");
    const aiEnvironment = dotenv.default.parse(readFileSync(path.join(aiDirectory, ".env")));
    if (!process.env.GROQ_API_KEY && aiEnvironment.GROQ_API_KEY) process.env.GROQ_API_KEY = aiEnvironment.GROQ_API_KEY;
  } catch {
    // Analyzer returns a safe configuration error when analysis is requested.
  }
}

const aiRequire = createRequire(path.join(aiDirectory, "package.json"));
const { analyzeContractRisks } = aiRequire("./src/risk-analyzer.js");

export default { analyzeContractRisks: (documentId, options = {}) => analyzeContractRisks(documentId, { ...options, db: pool }) };
