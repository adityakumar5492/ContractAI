const { VECTOR_SIZE } = require('./embedding-service');
const { searchChunks } = require('./vector-store');
const { pipelineError } = require('./pipeline-error');
const { DEFAULT_RESULT_LIMIT, MAX_RESULT_LIMIT } = require('./retrieval.config');

function validateSearchOptions(query, options) {
  if (typeof query !== 'string' || !query.trim()) {
    throw new Error('Search query must be a non-empty string.');
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('Search options must be an object.');
  }
  if (options.documentId !== undefined &&
      (typeof options.documentId !== 'string' || !options.documentId.trim())) {
    throw new Error('documentId must be a non-empty string when provided.');
  }

  const limit = options.limit ?? DEFAULT_RESULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RESULT_LIMIT) {
    throw new Error(`limit must be an integer between 1 and ${MAX_RESULT_LIMIT}.`);
  }

  const scoreThreshold = options.scoreThreshold;
  if (scoreThreshold !== undefined &&
      (typeof scoreThreshold !== 'number' || !Number.isFinite(scoreThreshold) || scoreThreshold < -1 || scoreThreshold > 1)) {
    throw new Error('scoreThreshold must be a finite cosine similarity value between -1 and 1.');
  }

  if (typeof options.companyId !== 'string' || !options.companyId.trim()) throw new Error('companyId is required.');
  return { limit, scoreThreshold };
}

async function searchRelevantChunks(query, options = {}) {
  let limit;
  let scoreThreshold;
  try {
    ({ limit, scoreThreshold } = validateSearchOptions(query, options));
    if (!options.db) throw new Error('Database connection is required for semantic search.');
  } catch (error) {
    throw pipelineError('company_scoped_retrieval', 'COMPANY_SCOPE_RETRIEVAL_FAILED',
      'Company-scoped retrieval could not be initialized.', error);
  }
  return searchChunks(options.db, { query, companyId: options.companyId, documentId: options.documentId,
    documentType: options.documentType, limit, scoreThreshold, embedder: options.embedder });
}

module.exports = {
  searchRelevantChunks,
  VECTOR_SIZE,
};
