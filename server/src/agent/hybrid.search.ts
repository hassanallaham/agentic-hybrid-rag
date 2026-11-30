import type { DB } from '../db/knex.ts';
import { getCategoryPath } from '../db/repositories/taxonomyRepo.ts';
import { assertValidTableName, getActiveEmbeddingModel } from '../db/vectorTableManager.ts';

export interface HybridSearchParams {
  queryText: string;
  queryEmbedding?: number[] | null;
  categoryId?: number | null;
  tagIds?: number[];
  matchAllTags?: boolean;
  topK?: number;
  candidatePool?: number;
  rrfK?: number;
}

export interface HydratedSearchChunk {
  chunkId: number;
  documentId: number;
  documentTitle: string;
  sourceType: string;
  filePath: string | null;
  sourceUrl: string | null;
  categoryId: number | null;
  categoryPath: string;
  tags: string[];
  headingPath: string;
  content: string;
  startLine: number;
  endLine: number;
  rrfScore: number;
  vecDistance: number | null;
  vecRank: number | null;
  ftsRank: number | null;
}

export function buildFtsQuery(rawQuery: string): string | null {
  const tokens = (rawQuery || '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t}"*`).join(' OR ');
}

export async function hybridSearch(
  db: DB,
  params: HybridSearchParams,
): Promise<HydratedSearchChunk[]> {
  const {
    queryText,
    queryEmbedding = null,
    categoryId = null,
    tagIds = [],
    matchAllTags = false,
    topK = 10,
    candidatePool = 40,
    rrfK = 60,
  } = params;

  const activeModel = await getActiveEmbeddingModel(db);
  const ftsQuery = buildFtsQuery(queryText);

  const validTagIds = (tagIds ?? []).filter((id) => Number.isInteger(id) && id > 0);
  const hasCategory = categoryId !== null && categoryId !== undefined;
  const hasTags = validTagIds.length > 0;
  const tagPlaceholders = hasTags ? validTagIds.map(() => '?').join(',') : 'NULL';

  let canUseVec = false;
  let vectorBuffer: Buffer | null = null;
  if (activeModel && queryEmbedding && queryEmbedding.length === activeModel.dimensions) {
    assertValidTableName(activeModel.table_name);
    vectorBuffer = Buffer.from(new Float32Array(queryEmbedding).buffer);
    canUseVec = true;
  }

  if (!canUseVec && !ftsQuery) {
    return [];
  }

  const vecCte = canUseVec
    ? `
      vec_matches AS (
        SELECT
          chunk_id,
          row_number() OVER (ORDER BY distance ASC) AS vec_rank,
          distance
        FROM ${activeModel!.table_name}
        WHERE embedding MATCH ?
          AND k = ?
          AND chunk_id IN (SELECT id FROM allowed_chunks)
      ),
    `
    : `
      vec_matches AS (
        SELECT NULL AS chunk_id, NULL AS vec_rank, NULL AS distance WHERE 0
      ),
    `;

  const sql = `
    WITH RECURSIVE
    category_tree(id) AS (
      SELECT id FROM categories WHERE id = ?
      UNION ALL
      SELECT c.id FROM categories c
      INNER JOIN category_tree ct ON c.parent_id = ct.id
    ),

    filtered_docs AS (
      SELECT d.id
      FROM documents d
      WHERE d.status = 'ready'
        AND (? = 0 OR d.category_id IN (SELECT id FROM category_tree))
        AND (
          ? = 0 OR d.id IN (
            SELECT dt.document_id
            FROM document_tags dt
            WHERE dt.tag_id IN (${tagPlaceholders})
            GROUP BY dt.document_id
            ${matchAllTags && hasTags ? `HAVING COUNT(DISTINCT dt.tag_id) = ${validTagIds.length}` : ''}
          )
        )
    ),

    allowed_chunks AS (
      SELECT c.id
      FROM chunks c
      INNER JOIN filtered_docs fd ON c.document_id = fd.id
    ),

    ${vecCte}

    fts_matches AS (
      SELECT
        rowid AS chunk_id,
        row_number() OVER (ORDER BY bm25(fts_chunks) ASC) AS fts_rank
      FROM fts_chunks
      WHERE ? IS NOT NULL
        AND fts_chunks MATCH ?
        AND rowid IN (SELECT id FROM allowed_chunks)
      LIMIT ?
    ),

    combined AS (
      SELECT
        COALESCE(v.chunk_id, f.chunk_id) AS chunk_id,
        (
          COALESCE(1.0 / (? + v.vec_rank), 0.0) +
          COALESCE(1.0 / (? + f.fts_rank), 0.0)
        ) AS rrf_score,
        v.distance AS vec_distance,
        v.vec_rank,
        f.fts_rank
      FROM vec_matches v
      FULL OUTER JOIN fts_matches f ON v.chunk_id = f.chunk_id
    )

    SELECT
      c.id AS chunk_id,
      c.heading_path,
      c.content,
      c.start_line,
      c.end_line,
      d.id AS document_id,
      d.title AS document_title,
      d.source_type,
      d.file_path,
      d.source_url,
      d.category_id,
      cb.rrf_score,
      cb.vec_distance,
      cb.vec_rank,
      cb.fts_rank
    FROM combined cb
    INNER JOIN chunks c ON c.id = cb.chunk_id
    INNER JOIN documents d ON d.id = c.document_id
    ORDER BY cb.rrf_score DESC
    LIMIT ?;
  `;

  const bindings: any[] = [
    hasCategory ? categoryId : -1,
    hasCategory ? 1 : 0,
    hasTags ? 1 : 0,
    ...(hasTags ? validTagIds : []),
    ...(canUseVec ? [vectorBuffer, candidatePool] : []),
    ftsQuery,
    ftsQuery || '',
    candidatePool,
    rrfK,
    rrfK,
    topK,
  ];

  const rows = (await db.raw(sql, bindings)) as any[];
  if (!rows || rows.length === 0) return [];

  const docIds = Array.from(new Set(rows.map((r) => Number(r.document_id))));
  const tagLinks = (await db('document_tags as dt')
    .join('tags as t', 't.id', 'dt.tag_id')
    .whereIn('dt.document_id', docIds)
    .select('dt.document_id', 't.name')) as Array<{ document_id: number; name: string }>;

  const tagsByDoc = new Map<number, string[]>();
  for (const l of tagLinks) {
    if (!tagsByDoc.has(l.document_id)) tagsByDoc.set(l.document_id, []);
    tagsByDoc.get(l.document_id)!.push(l.name);
  }

  const catCache = new Map<number, string>();
  const hydrated: HydratedSearchChunk[] = [];

  for (const r of rows) {
    let categoryPath = '';
    if (r.category_id) {
      if (!catCache.has(r.category_id)) {
        catCache.set(r.category_id, await getCategoryPath(db, r.category_id));
      }
      categoryPath = catCache.get(r.category_id)!;
    }

    hydrated.push({
      chunkId: Number(r.chunk_id),
      documentId: Number(r.document_id),
      documentTitle: String(r.document_title),
      sourceType: String(r.source_type),
      filePath: r.file_path ?? null,
      sourceUrl: r.source_url ?? null,
      categoryId: r.category_id ? Number(r.category_id) : null,
      categoryPath,
      tags: tagsByDoc.get(Number(r.document_id)) ?? [],
      headingPath: String(r.heading_path ?? ''),
      content: String(r.content),
      startLine: Number(r.start_line),
      endLine: Number(r.end_line),
      rrfScore: Number(r.rrf_score ?? 0),
      vecDistance: r.vec_distance !== null && r.vec_distance !== undefined ? Number(r.vec_distance) : null,
      vecRank: r.vec_rank !== null && r.vec_rank !== undefined ? Number(r.vec_rank) : null,
      ftsRank: r.fts_rank !== null && r.fts_rank !== undefined ? Number(r.fts_rank) : null,
    });
  }

  return hydrated;
}
