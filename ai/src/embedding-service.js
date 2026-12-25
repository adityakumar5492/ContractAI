const VECTOR_SIZE = 384;
const MODEL = 'Xenova/all-MiniLM-L6-v2';
const { pipelineError } = require('./pipeline-error');
let extractorPromise;

async function getExtractor() {
  if (!extractorPromise) {
    extractorPromise = import('@xenova/transformers').then(async ({ pipeline, env }) => {
      env.allowLocalModels = true;
      return pipeline('feature-extraction', MODEL);
    }).catch((error) => { extractorPromise = null; throw error; });
  }
  return extractorPromise;
}

function validateEmbedding(vector) {
  if (!Array.isArray(vector) || vector.length !== VECTOR_SIZE ||
      vector.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
    throw new Error(`Embedding must contain exactly ${VECTOR_SIZE} finite values.`);
  }
  return vector;
}

async function embedText(text, embedder) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Embedding text must be non-empty.');
  try {
    const extractor = embedder || await getExtractor();
    const output = await extractor(text.trim(), { pooling: 'mean', normalize: true });
    return validateEmbedding(Array.from(output.data));
  } catch (error) {
    throw pipelineError('embedding_generation', 'EMBEDDING_FAILED', 'Embedding generation failed.', error);
  }
}

module.exports = { MODEL, VECTOR_SIZE, embedText, validateEmbedding };
