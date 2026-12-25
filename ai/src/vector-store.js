const { embedText, validateEmbedding } = require('./embedding-service');
const { pipelineError } = require('./pipeline-error');

function vectorLiteral(vector) { return `[${validateEmbedding(vector).join(',')}]`; }

async function replaceDocumentChunks(db, { documentId, companyId, documentType, chunks, embedder }) {
  if (!db?.query || typeof companyId !== 'string' || !companyId.trim() ||
      typeof documentId !== 'string' || !documentId.trim() ||
      !['contract', 'policy'].includes(documentType) || !Array.isArray(chunks) || chunks.length === 0) {
    throw new Error('A database connection, companyId, and supported document type are required.');
  }
  let previousIndex = -1;
  for (const chunk of chunks) {
    if (!Number.isInteger(chunk?.index) || chunk.index < 0 || chunk.index <= previousIndex ||
        typeof chunk.text !== 'string' || !chunk.text.trim()) {
      throw new Error('Chunks must have unique increasing indices and non-empty text.');
    }
    previousIndex = chunk.index;
  }
  const parent = documentType === 'contract'
    ? await db.query(`SELECT d.id FROM contract_documents d JOIN contracts c ON c.id=d.contract_id WHERE d.id=$1 AND c.company_id=$2`, [documentId, companyId])
    : await db.query('SELECT id FROM policies WHERE id=$1 AND company_id=$2', [documentId, companyId]);
  if (!parent.rows[0]) throw new Error('Document does not belong to the authenticated company.');

  const embedded = [];
  for (const chunk of chunks) {
    embedded.push({ ...chunk, embedding: await embedText(chunk.text, embedder) });
  }
  try {
    await db.query('DELETE FROM document_chunks WHERE document_id=$1 AND document_type=$2', [documentId, documentType]);
    for (const chunk of embedded) {
      await db.query(`INSERT INTO document_chunks(document_id,company_id,document_type,chunk_index,content,embedding,metadata)
        VALUES($1,$2,$3,$4,$5,$6::extensions.vector(384),$7::jsonb)
        ON CONFLICT(document_id,document_type,chunk_index) DO UPDATE SET company_id=EXCLUDED.company_id,content=EXCLUDED.content,embedding=EXCLUDED.embedding,metadata=EXCLUDED.metadata,updated_at=NOW()`,
      [documentId, companyId, documentType, chunk.index, chunk.text, vectorLiteral(chunk.embedding), JSON.stringify({ characterCount: chunk.text.length })]);
      if (documentType === 'contract') await db.query(`INSERT INTO contract_chunks(contract_id,document_id,chunk_index,content)
        SELECT contract_id,id,$2,$3 FROM contract_documents WHERE id=$1
        ON CONFLICT(document_id,chunk_index) WHERE document_id IS NOT NULL DO UPDATE SET content=EXCLUDED.content`, [documentId, chunk.index, chunk.text]);
      else await db.query(`INSERT INTO policy_chunks(policy_id,chunk_index,content) VALUES($1,$2,$3)
        ON CONFLICT(policy_id,chunk_index) DO UPDATE SET content=EXCLUDED.content`, [documentId, chunk.index, chunk.text]);
    }
    const maxIndex = new Set(chunks.map((chunk) => chunk.index));
    await db.query('DELETE FROM document_chunks WHERE document_id=$1 AND document_type=$2 AND NOT (chunk_index = ANY($3::int[]))', [documentId, documentType, [...maxIndex]]);
    if (documentType === 'contract') await db.query(`DELETE FROM contract_chunks WHERE document_id=$1 AND NOT (chunk_index=ANY($2::int[]))`, [documentId, [...maxIndex]]);
    else await db.query('DELETE FROM policy_chunks WHERE policy_id=$1 AND NOT (chunk_index=ANY($2::int[]))', [documentId, [...maxIndex]]);
    return { indexedCount: embedded.length };
  } catch (error) { throw error; }
}

async function searchChunks(db, { query, companyId, documentId, documentType, limit = 8, scoreThreshold = -1, embedder }) {
  const embedding = await embedText(query, embedder);
  let result;
  try {
    result = await db.query('SELECT * FROM search_document_chunks($1::extensions.vector(384),$2,$3,$4,$5,$6)',
      [vectorLiteral(embedding), companyId, documentId || null, documentType || null, limit, scoreThreshold]);
  } catch (error) {
    throw pipelineError('postgres_pgvector_query', 'PGVECTOR_QUERY_FAILED', 'PostgreSQL pgvector search failed.', error);
  }
  return result.rows.map((row) => ({ documentId: row.document_id, documentType: row.document_type,
    chunkIndex: row.chunk_index, text: row.content, score: Number(row.similarity), metadata: row.metadata }));
}

module.exports = { replaceDocumentChunks, searchChunks };
