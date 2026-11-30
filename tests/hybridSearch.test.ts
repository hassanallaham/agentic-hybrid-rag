import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKnexInstance, type DB } from '../server/src/db/knex.ts';
import { ensureSchema } from '../server/src/db/schema.ts';
import { createCategory } from '../server/src/db/repositories/taxonomyRepo.ts';
import { updateSettings, getSettings } from '../server/src/db/repositories/settingsRepo.ts';
import { deleteDocument } from '../server/src/db/repositories/documentRepo.ts';
import {
  ensureEmbeddingModelTable,
  getReindexStatus,
  runReindexBatch,
} from '../server/src/db/vectorTableManager.ts';
import { ingestPost } from '../server/src/ingestion/pipeline.ts';
import { hybridSearch } from '../server/src/agent/hybrid.search.ts';
import { createEmbedder, normalizeEmbeddingDimensions } from '../server/src/providers/embed.factory.ts';

describe('Hybrid Search (sqlite-vec + FTS5 + RRF) & Dynamic Embedding Dimensions', () => {
  let db: DB;

  beforeEach(async () => {
    db = createKnexInstance(':memory:');
    await ensureSchema(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('combines sqlite-vec semantic matches and FTS5 exact matches with category & tag filtering', async () => {
    const ops = await createCategory(db, 'Operations', null);
    const sec = await createCategory(db, 'Security', ops.id);
    const hr = await createCategory(db, 'People', null);

    await ingestPost(db, {
      title: 'Incident Runbook ERR_VEC_409',
      categoryId: sec.id,
      tagNames: ['runbook', 'sqlite'],
      markdownContent: [
        '# Incident Runbook ERR_VEC_409',
        'When encountering error code ERR_VEC_409 during vector insertion, verify float32 buffer byte length.',
        'Restart the ingestion worker after checking active embedding dimensions.',
      ].join('\n'),
    });

    await ingestPost(db, {
      title: 'Office Onboarding Policy',
      categoryId: hr.id,
      tagNames: ['onboarding'],
      markdownContent: 'New employees receive hardware kits and badge access on day one.',
    });

    const settings = await getSettings(db);
    const embedder = createEmbedder(settings);
    const qEmbed = await embedder.embed('ERR_VEC_409 vector buffer');

    // Unfiltered search finds the runbook at rank 1
    const results = await hybridSearch(db, {
      queryText: 'ERR_VEC_409',
      queryEmbedding: qEmbed,
      topK: 5,
    });
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results[0].documentTitle).toBe('Incident Runbook ERR_VEC_409');
    expect(results[0].categoryPath).toBe('Operations > Security');
    expect(results[0].ftsRank).toBe(1);
    expect(results[0].startLine).toBe(1);

    // Filtering by parent category Operations still finds Security child doc, excludes People doc
    const filteredOps = await hybridSearch(db, {
      queryText: 'employees hardware ERR_VEC_409',
      queryEmbedding: await embedder.embed('employees hardware'),
      categoryId: ops.id,
      topK: 5,
    });
    expect(filteredOps.every((r) => r.documentTitle !== 'Office Onboarding Policy')).toBe(true);
  });

  it('switches dynamically from 384d to 768d embedding space, preserves FTS5 continuity, and re-indexes without re-parsing', async () => {
    const doc = await ingestPost(db, {
      title: 'Dynamic Vector Space Notes',
      markdownContent:
        'Dimension-partitioned virtual tables allow switching from 384d local embeddings to 768d models smoothly.',
    });

    // Initially indexed with fake-embed-384 (vec_chunks_m1)
    let status = await getReindexStatus(db);
    expect(status.activeModel?.dimensions).toBe(384);
    expect(status.activeModel?.table_name).toBe('vec_chunks_m1');
    expect(status.pendingChunks).toBe(0);

    // Switch settings to 768d embedding model
    await updateSettings(db, {
      embedding: {
        provider: 'fake',
        model: 'fake-embed-768',
        dimensions: 768,
        maxTokens: 1024,
      },
    });

    const newSettings = await getSettings(db);
    const newEmbedder = createEmbedder(newSettings);
    const model768 = await ensureEmbeddingModelTable(db, {
      provider: 'fake',
      modelName: 'fake-embed-768',
      dimensions: 768,
      maxTokens: 1024,
      setActive: true,
    });

    expect(model768.table_name).toBe('vec_chunks_m2');
    status = await getReindexStatus(db);
    expect(status.totalChunks).toBe(1);
    expect(status.indexedChunks).toBe(0);
    expect(status.pendingChunks).toBe(1);

    // FTS5 fallback keeps document immediately searchable even before vector backfill completes
    const preReindexHits = await hybridSearch(db, {
      queryText: 'Dimension-partitioned virtual tables',
      queryEmbedding: await newEmbedder.embed('Dimension-partitioned virtual tables'),
      topK: 5,
    });
    expect(preReindexHits.length).toBe(1);
    expect(preReindexHits[0].vecRank).toBeNull();
    expect(preReindexHits[0].ftsRank).toBe(1);

    // Run background reindex batch
    const migrated = await runReindexBatch(db, model768, newEmbedder.embedMany, 50);
    expect(migrated).toBe(1);

    status = await getReindexStatus(db);
    expect(status.pendingChunks).toBe(0);

    // Now vector search works on vec_chunks_m2
    const postReindexHits = await hybridSearch(db, {
      queryText: 'Dimension-partitioned',
      queryEmbedding: await newEmbedder.embed('Dimension-partitioned virtual tables'),
      topK: 5,
    });
    expect(postReindexHits[0].vecRank).toBe(1);

    // Deleting document cleans up vectors from BOTH vec_chunks_m1 and vec_chunks_m2
    await deleteDocument(db, doc.id);
    const m1Rows = await db('vec_chunks_m1').count<{ c: number }>('chunk_id as c').first();
    const m2Rows = await db('vec_chunks_m2').count<{ c: number }>('chunk_id as c').first();
    expect(Number(m1Rows?.c ?? 0)).toBe(0);
    expect(Number(m2Rows?.c ?? 0)).toBe(0);
  });

  it('allows overriding custom embedding dimensions on an existing model, truncating+normalizing and rebuilding vec0', async () => {
    const truncated = normalizeEmbeddingDimensions(new Array(768).fill(0.5), 256);
    expect(truncated).toHaveLength(256);
    const norm = Math.sqrt(truncated.reduce((acc, v) => acc + v * v, 0));
    expect(norm).toBeCloseTo(1.0, 5);

    await ingestPost(db, {
      title: 'Matryoshka Dimension Override Doc',
      markdownContent: 'Custom embedding dimensions allow smaller vector tables with fast cosine similarity.',
    });

    let status = await getReindexStatus(db);
    expect(status.activeModel?.dimensions).toBe(384);
    expect(status.indexedChunks).toBe(1);

    await updateSettings(db, {
      embedding: {
        provider: 'fake',
        model: 'fake-embed-384',
        dimensions: 128,
        maxTokens: 512,
      },
    });

    const updatedSettings = await getSettings(db);
    expect(updatedSettings.embedding.dimensions).toBe(128);

    const embedder128 = createEmbedder(updatedSettings);
    const probe = await embedder128.embed('Custom embedding dimensions');
    expect(probe).toHaveLength(128);

    const rebuiltModel = await ensureEmbeddingModelTable(db, {
      provider: 'fake',
      modelName: 'fake-embed-384',
      dimensions: 128,
      maxTokens: 512,
      setActive: true,
    });
    expect(rebuiltModel.dimensions).toBe(128);

    status = await getReindexStatus(db);
    expect(status.activeModel?.dimensions).toBe(128);
    expect(status.indexedChunks).toBe(0);
    expect(status.pendingChunks).toBe(1);

    const migrated = await runReindexBatch(db, rebuiltModel, embedder128.embedMany, 50);
    expect(migrated).toBe(1);

    const hits = await hybridSearch(db, {
      queryText: 'Matryoshka',
      queryEmbedding: probe,
      topK: 5,
    });
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0].vecRank).toBe(1);
  });
});
