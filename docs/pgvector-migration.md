# Supabase pgvector migration

Apply [`20261220_pgvector_document_chunks.sql`](../database/migrations/20261220_pgvector_document_chunks.sql) to the existing Supabase PostgreSQL database with the project's SQL migration workflow. It adds a 384-dimensional chunk vector table, cosine HNSW index, tenant-filtered search function, and document deletion cleanup triggers. It does not delete existing records or files.

The server uses its existing `DATABASE_URL` pool. Keep `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and `GROQ_API_KEY` server-side. The AI package uses `@xenova/transformers` with `Xenova/all-MiniLM-L6-v2`; the first embedding call needs the model artifact available in the Transformers cache or network access to download it.

After the migration is applied and the server is deployed, an authenticated company ADMIN can POST to `/api/policies/reindex` (with the normal Clerk session). The endpoint re-reads that company's contract and policy PDFs from Supabase Storage and returns `indexed`, `failed`, and per-document reasons. Re-running it replaces each document's chunks by stable document/type/chunk-index keys.

Policy deletion and contract document deletion remove matching vectors through PostgreSQL triggers. Policy semantic search excludes inactive policies. Contract risk analysis retrieves contract chunks and active policy chunks within the authenticated company and accepts a policy association only when its ID came from that retrieval set.
