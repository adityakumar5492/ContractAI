const { extractPdfText } = require('./pdf-extractor');
const { chunkText } = require('./chunker');
const { replaceDocumentChunks } = require('./vector-store');

async function ingestContractDocument(input, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('Ingestion options must be an object.');
  }
  if (typeof options.documentId !== 'string' || !options.documentId.trim()) {
    throw new Error('A non-empty documentId is required.');
  }

  const documentId = options.documentId.trim();
  const extracted = await extractPdfText(input);
  if (!extracted.text.trim() || extracted.characterCount === 0) {
    throw new Error('The PDF contains no text to ingest.');
  }

  let chunkResult;
  try {
    chunkResult = await chunkText(extracted.text);
  } catch {
    throw new Error('Unable to split the extracted PDF text into chunks.');
  }
  if (!chunkResult.chunks.length) {
    throw new Error('The PDF contains no chunks to ingest.');
  }

  if (!options.db || !options.companyId) throw new Error('Database and authenticated company context are required.');
  await replaceDocumentChunks(options.db, {
    documentId,
    companyId: options.companyId,
    documentType: options.documentType || 'contract',
    chunks: chunkResult.chunks,
    embedder: options.embedder,
  });

  return {
    documentId,
    pageCount: extracted.pageCount,
    characterCount: extracted.characterCount,
    chunkCount: chunkResult.totalChunks,
    chunks: chunkResult.chunks.map((chunk) => ({
      chunkIndex: chunk.index,
      content: chunk.text,
      characterCount: chunk.characterCount,
    })),
  };
}

module.exports = { ingestContractDocument };
