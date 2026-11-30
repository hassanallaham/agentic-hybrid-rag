import type { DB } from './knex.ts';

export interface EmbeddingModelRecord {
  id: number;
  provider: string;
  model_name: string;
  dimensions: number;
  max_tokens: number;
  table_name: string;
  is_active: boolean | number;
}

export interface ChunkInsertInput {
  index: number;
  headingPath: string;
  content: string;
  contextualContent: string;
  startLine: number;
  endLine: number;
  tokenCount: number;
  embedding: number[];
}

export function assertValidTableName(tableName: string): void {
  if (!/^vec_chunks_m\d+$/.test(tableName)) {
    throw new Error(`Unsafe vector table identifier: ${tableName}`);
  }
}

export async function ensureEmbeddingModelTable(
  db: DB,
  opts: {
    provider: string;
    modelName: string;
    dimensions: number;
    maxTokens?: number;
    setActive?: boolean;
  },
): Promise<EmbeddingModelRecord> {
  const dim = Number(opts.dimensions);
  if (!Number.isInteger(dim) || dim <= 0 || dim > 8192) {
    throw new Error(`Invalid vector dimensions: ${opts.dimensions}`);
  }

  const maxTokens = opts.maxTokens && opts.maxTokens > 64 ? opts.maxTokens : 512;
  const setActive = opts.setActive ?? true;

  return db.transaction(async (trx) => {
    let model = (await trx('embedding_models')
      .where({ provider: opts.provider, model_name: opts.modelName })
      .first()) as EmbeddingModelRecord | undefined;

    if (!model) {
      const [id] = await trx('embedding_models').insert({
        provider: opts.provider,
        model_name: opts.modelName,
        dimensions: dim,
        max_tokens: maxTokens,
        table_name: `pending_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        is_active: false,
      });

      const tableName = `vec_chunks_m${id}`;
      await trx('embedding_models')
        .where({ id })
        .update({ table_name: tableName });

      await trx.raw(`
        CREATE VIRTUAL TABLE IF NOT EXISTS ${tableName} USING vec0(
          chunk_id INTEGER PRIMARY KEY,
          embedding float[${dim}] distance_metric=cosine
        );
      `);

      model = (await trx('embedding_models').where({ id }).first()) as EmbeddingModelRecord;
    } else if (model.dimensions !== dim) {
      assertValidTableName(model.table_name);
      await trx.raw(`DROP TABLE IF EXISTS ${model.table_name}`);
      await trx.raw(`
        CREATE VIRTUAL TABLE ${model.table_name} USING vec0(
          chunk_id INTEGER PRIMARY KEY,
          embedding float[${dim}] distance_metric=cosine
        );
      `);
      await trx('embedding_models')
        .where({ id: model.id })
        .update({ dimensions: dim, max_tokens: maxTokens });
      model.dimensions = dim;
      model.max_tokens = maxTokens;
    } else {
      assertValidTableName(model.table_name);
      await trx.raw(`
        CREATE VIRTUAL TABLE IF NOT EXISTS ${model.table_name} USING vec0(
          chunk_id INTEGER PRIMARY KEY,
          embedding float[${model.dimensions}] distance_metric=cosine
        );
      `);
      if (opts.maxTokens && model.max_tokens !== maxTokens) {
        await trx('embedding_models').where({ id: model.id }).update({ max_tokens: maxTokens });
        model.max_tokens = maxTokens;
      }
    }

    if (setActive) {
      await trx('embedding_models').update({ is_active: false });
      await trx('embedding_models').where({ id: model.id }).update({ is_active: true });
      model.is_active = true;
    }

    return model;
  });
}

export async function getActiveEmbeddingModel(db: DB): Promise<EmbeddingModelRecord | null> {
  const row = (await db('embedding_models').where({ is_active: true }).first()) as
    | EmbeddingModelRecord
    | undefined;
  return row ?? null;
}

export async function listEmbeddingModels(db: DB): Promise<EmbeddingModelRecord[]> {
  return (await db('embedding_models').orderBy('id', 'asc')) as EmbeddingModelRecord[];
}

export async function insertDocumentChunksWithVectors(
  db: DB,
  documentId: number,
  activeModel: EmbeddingModelRecord,
  chunks: ChunkInsertInput[],
): Promise<number[]> {
  assertValidTableName(activeModel.table_name);

  return db.transaction(async (trx) => {
    const insertedIds: number[] = [];

    for (const chunk of chunks) {
      if (chunk.embedding.length !== activeModel.dimensions) {
        throw new Error(
          `Dimension mismatch: expected ${activeModel.dimensions}, got ${chunk.embedding.length}`,
        );
      }

      const [chunkId] = await trx('chunks').insert({
        document_id: documentId,
        chunk_index: chunk.index,
        heading_path: chunk.headingPath,
        content: chunk.content,
        contextual_content: chunk.contextualContent,
        start_line: chunk.startLine,
        end_line: chunk.endLine,
        token_count: chunk.tokenCount,
      });

      const vectorBuffer = Buffer.from(new Float32Array(chunk.embedding).buffer);
      await trx.raw(
        `INSERT INTO ${activeModel.table_name} (chunk_id, embedding) VALUES (?, ?)`,
        [BigInt(chunkId) as unknown as number, vectorBuffer],
      );

      insertedIds.push(chunkId);
    }

    return insertedIds;
  });
}

export async function deleteDocumentVectors(db: DB, documentId: number): Promise<void> {
  const models = (await db('embedding_models').select('table_name')) as Array<{
    table_name: string;
  }>;

  for (const { table_name } of models) {
    if (!/^vec_chunks_m\d+$/.test(table_name)) continue;
    await db.raw(
      `DELETE FROM ${table_name} WHERE chunk_id IN (SELECT id FROM chunks WHERE document_id = ?)`,
      [documentId],
    );
  }
}

export interface ReindexStatus {
  activeModel: EmbeddingModelRecord | null;
  totalChunks: number;
  indexedChunks: number;
  pendingChunks: number;
}

export async function getReindexStatus(db: DB): Promise<ReindexStatus> {
  const activeModel = await getActiveEmbeddingModel(db);
  const totalRow = (await db('chunks').count<{ count: number }>('id as count').first()) ?? {
    count: 0,
  };
  const totalChunks = Number(totalRow.count || 0);

  if (!activeModel) {
    return { activeModel: null, totalChunks, indexedChunks: 0, pendingChunks: totalChunks };
  }

  assertValidTableName(activeModel.table_name);
  const indexedRow = (await db(activeModel.table_name)
    .count<{ count: number }>('chunk_id as count')
    .first()) ?? { count: 0 };
  const indexedChunks = Number(indexedRow.count || 0);

  return {
    activeModel,
    totalChunks,
    indexedChunks,
    pendingChunks: Math.max(0, totalChunks - indexedChunks),
  };
}

export async function runReindexBatch(
  db: DB,
  activeModel: EmbeddingModelRecord,
  embedManyFn: (texts: string[]) => Promise<number[][]>,
  batchSize = 50,
): Promise<number> {
  assertValidTableName(activeModel.table_name);

  const missingChunks = (await db('chunks')
    .select('id', 'contextual_content')
    .whereRaw(`id NOT IN (SELECT chunk_id FROM ${activeModel.table_name})`)
    .orderBy('id', 'asc')
    .limit(batchSize)) as Array<{ id: number; contextual_content: string }>;

  if (missingChunks.length === 0) return 0;

  const embeddings = await embedManyFn(missingChunks.map((c) => c.contextual_content));

  await db.transaction(async (trx) => {
    for (let i = 0; i < missingChunks.length; i++) {
      const vec = embeddings[i];
      if (!vec || vec.length !== activeModel.dimensions) {
        throw new Error(
          `Dimension mismatch during reindex: expected ${activeModel.dimensions}, got ${vec?.length}`,
        );
      }
      const buffer = Buffer.from(new Float32Array(vec).buffer);
      await trx.raw(
        `INSERT OR REPLACE INTO ${activeModel.table_name} (chunk_id, embedding) VALUES (?, ?)`,
        [BigInt(missingChunks[i].id) as unknown as number, buffer],
      );
    }
  });

  return missingChunks.length;
}
