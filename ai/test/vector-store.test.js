const test = require('node:test');
const assert = require('node:assert/strict');
const { embedText, validateEmbedding } = require('../src/embedding-service');
const { replaceDocumentChunks, searchChunks } = require('../src/vector-store');
const { searchRelevantChunks } = require('../src/retriever');

const vector = Array(384).fill(0.01);
const embedder = async () => ({ data: Float32Array.from(vector) });
function fakeDb(parentRows = [{ id: 'doc-1' }]) {
  const calls = [];
  return { calls, async query(sql, params = []) {
    calls.push({ sql, params });
    if (/SELECT d\.id|SELECT id FROM policies/.test(sql)) return { rows: parentRows };
    if (/search_document_chunks/.test(sql)) return { rows: [{ document_id: 'doc-1', document_type: 'policy', chunk_index: 2, content: 'x', metadata: {}, similarity: 0.9 }] };
    return { rows: [] };
  } };
}

test('embedding dimension validation accepts only finite 384-value vectors', () => {
  assert.equal(validateEmbedding(vector).length, 384);
  assert.throws(() => validateEmbedding(Array(383).fill(0)), /384/);
  assert.throws(() => validateEmbedding([...vector.slice(1), Infinity]), /finite/);
});

test('embedding generation trims input and validates the model output dimension', async () => {
  let received;
  const generated = await embedText('  contract clause  ', async (input, options) => {
    received = { input, options };
    return { data: Float32Array.from(vector) };
  });
  assert.equal(received.input, 'contract clause');
  assert.deepEqual(received.options, { pooling: 'mean', normalize: true });
  assert.equal(generated.length, 384);
  await assert.rejects(
    embedText('bad output', async () => ({ data: Float32Array.from([1, 2]) })),
    (error) => error.code === 'EMBEDDING_FAILED' && /384/.test(error.cause.message),
  );
});

test('contract and policy chunks insert idempotently with tenant and stable chunk keys', async () => {
  for (const documentType of ['contract', 'policy']) {
    const db = fakeDb();
    await replaceDocumentChunks(db, { documentId: 'doc-1', companyId: 'company-a', documentType,
      chunks: [{ index: 0, text: 'chunk text' }], embedder });
    assert.ok(db.calls.some(({ sql }) => /ON CONFLICT\(document_id,document_type,chunk_index\)/.test(sql)));
    assert.ok(db.calls.some(({ sql, params }) => /company_id/.test(sql) && params.includes('company-a')));
  }
});

test('cross-company document insertion is rejected before vector writes', async () => {
  const db = fakeDb([]);
  await assert.rejects(replaceDocumentChunks(db, { documentId: 'doc-1', companyId: 'company-b', documentType: 'policy',
    chunks: [{ index: 0, text: 'chunk text' }], embedder }), /authenticated company/);
  assert.equal(db.calls.some(({ sql }) => /INSERT INTO document_chunks/.test(sql)), false);
});

test('semantic lookup supplies company, document filters and cosine threshold to SQL function', async () => {
  const db = fakeDb();
  const rows = await searchChunks(db, { query: 'query text', companyId: 'company-a', documentId: 'doc-1',
    documentType: 'contract', limit: 4, scoreThreshold: 0.6, embedder });
  const call = db.calls.find(({ sql }) => /search_document_chunks/.test(sql));
  assert.deepEqual(call.params.slice(1), ['company-a', 'doc-1', 'contract', 4, 0.6]);
  assert.equal(rows[0].score, 0.9);
});

test('database failures surface without being hidden', async () => {
  const db = fakeDb();
  db.query = async (sql) => {
    if (/SELECT d\.id/.test(sql)) return { rows: [{ id: 'doc-1' }] };
    throw new Error('database unavailable');
  };
  await assert.rejects(replaceDocumentChunks(db, { documentId: 'doc-1', companyId: 'company-a', documentType: 'policy',
    chunks: [{ index: 0, text: 'chunk text' }], embedder }), /database unavailable/);
});

test('company scope configuration failures carry a retrieval stage and safe code', async () => {
  await assert.rejects(searchRelevantChunks('query text', { db: fakeDb() }),
    (error) => error.stage === 'company_scoped_retrieval' && error.code === 'COMPANY_SCOPE_RETRIEVAL_FAILED');
});

test('PostgreSQL pgvector query failures preserve the original cause and stage', async () => {
  const db = fakeDb();
  db.query = async (sql) => {
    if (/search_document_chunks/.test(sql)) throw new Error('synthetic pgvector operator failure');
    return { rows: [{ id: 'doc-1' }] };
  };
  await assert.rejects(searchChunks(db, {
    query: 'query text', companyId: 'company-a', documentType: 'contract', embedder,
  }), (error) => error.code === 'PGVECTOR_QUERY_FAILED' &&
    error.stage === 'postgres_pgvector_query' && error.cause.message === 'synthetic pgvector operator failure');
});

test('active policy coverage query failures are reported as PostgreSQL failures', async () => {
  const { ensureActivePoliciesIndexed } = require('../src/clause-extractor');
  await assert.rejects(ensureActivePoliciesIndexed({ query: async () => { throw new Error('database unavailable'); } }, 'company-a'),
    (error) => error.code === 'PGVECTOR_QUERY_FAILED' && error.stage === 'postgres_pgvector_query');
});
