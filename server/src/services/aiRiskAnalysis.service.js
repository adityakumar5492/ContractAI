import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pool from "../config/db.js";

const serverDirectory = path.dirname(fileURLToPath(import.meta.url));
const aiDirectory = path.resolve(serverDirectory, "../../../ai");

// Production and server/.env settings take precedence. Load local AI settings
// only as a fallback for developers who keep provider credentials in ai/.env.
if (!process.env.GROQ_API_KEY || !process.env.GEMINI_API_KEY || !process.env.AI_RISK_PROVIDER || !process.env.GEMINI_MODEL) {
  try {
    const { readFileSync } = await import("node:fs");
    const dotenv = await import("dotenv");
    const aiEnvironment = dotenv.default.parse(readFileSync(path.join(aiDirectory, ".env")));
    for (const key of ["GROQ_API_KEY", "GEMINI_API_KEY", "AI_RISK_PROVIDER", "GEMINI_MODEL"]) {
      if (!process.env[key] && aiEnvironment[key]) process.env[key] = aiEnvironment[key];
    }
  } catch {
    // Analyzer returns a safe configuration error when a provider is requested.
  }
}

const aiRequire = createRequire(path.join(aiDirectory, "package.json"));
const { analyzeContractRisks } = aiRequire("./src/risk-analyzer.js");

export default { analyzeContractRisks: (documentId, options = {}) => analyzeContractRisks(documentId, { ...options, db: pool }) };
