CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS document_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  document_type TEXT NOT NULL CHECK (document_type IN ('contract', 'policy')),
  chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
  content TEXT NOT NULL,
  embedding extensions.vector(384) NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (document_id, document_type, chunk_index)
);

ALTER TABLE contract_chunks
  ADD COLUMN IF NOT EXISTS document_id UUID REFERENCES contract_documents(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_document_chunks_company_type
  ON document_chunks (company_id, document_type, document_id);
CREATE INDEX IF NOT EXISTS idx_document_chunks_embedding_hnsw
  ON document_chunks USING hnsw (embedding extensions.vector_cosine_ops);

CREATE UNIQUE INDEX IF NOT EXISTS idx_contract_chunks_document_chunk_unique
  ON contract_chunks(document_id, chunk_index) WHERE document_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_policy_chunks_policy_chunk_unique ON policy_chunks(policy_id, chunk_index);

CREATE OR REPLACE FUNCTION delete_contract_document_vectors() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM document_chunks WHERE document_id = OLD.id AND document_type = 'contract';
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS contract_document_vectors_cleanup ON contract_documents;
CREATE TRIGGER contract_document_vectors_cleanup AFTER DELETE ON contract_documents
FOR EACH ROW EXECUTE FUNCTION delete_contract_document_vectors();

CREATE OR REPLACE FUNCTION delete_policy_vectors() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM document_chunks WHERE document_id = OLD.id AND document_type = 'policy';
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS policy_vectors_cleanup ON policies;
CREATE TRIGGER policy_vectors_cleanup AFTER DELETE ON policies
FOR EACH ROW EXECUTE FUNCTION delete_policy_vectors();

CREATE OR REPLACE FUNCTION search_document_chunks(
  query_embedding extensions.vector(384),
  requested_company_id UUID,
  requested_document_id UUID DEFAULT NULL,
  requested_document_type TEXT DEFAULT NULL,
  result_limit INTEGER DEFAULT 8,
  minimum_similarity DOUBLE PRECISION DEFAULT -1
)
RETURNS TABLE (
  document_id UUID,
  document_type TEXT,
  chunk_index INTEGER,
  content TEXT,
  metadata JSONB,
  similarity DOUBLE PRECISION
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, extensions
AS $$
BEGIN
  IF requested_company_id IS NULL THEN RAISE EXCEPTION 'company_id is required'; END IF;
  IF result_limit < 1 OR result_limit > 100 THEN RAISE EXCEPTION 'result_limit must be between 1 and 100'; END IF;
  IF minimum_similarity < -1 OR minimum_similarity > 1 THEN RAISE EXCEPTION 'minimum_similarity must be between -1 and 1'; END IF;

  RETURN QUERY
  SELECT dc.document_id, dc.document_type, dc.chunk_index, dc.content, dc.metadata,
         (1 - (dc.embedding OPERATOR(extensions.<=>) query_embedding))::DOUBLE PRECISION
  FROM public.document_chunks dc
  WHERE dc.company_id = requested_company_id
    AND (requested_document_id IS NULL OR dc.document_id = requested_document_id)
    AND (requested_document_type IS NULL OR dc.document_type = requested_document_type)
    AND (dc.document_type <> 'contract' OR EXISTS (
      SELECT 1 FROM public.contract_documents d JOIN public.contracts c ON c.id=d.contract_id
      WHERE d.id=dc.document_id AND c.company_id=requested_company_id))
    AND (dc.document_type <> 'policy' OR EXISTS (
      SELECT 1 FROM public.policies p WHERE p.id=dc.document_id AND p.company_id=requested_company_id AND p.is_active))
    AND (1 - (dc.embedding OPERATOR(extensions.<=>) query_embedding)) >= minimum_similarity
  ORDER BY dc.embedding OPERATOR(extensions.<=>) query_embedding
  LIMIT result_limit;
END;
$$;

-- This function accepts a company ID as an argument, so only the trusted
-- backend database role (the migration/function owner) may call it. The API
-- clients must not be able to choose another tenant's ID through PostgREST.
REVOKE ALL ON TABLE public.document_chunks FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION search_document_chunks(
  extensions.vector, UUID, UUID, TEXT, INTEGER, DOUBLE PRECISION
) FROM PUBLIC, anon, authenticated;

