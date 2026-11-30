import fs from 'node:fs/promises';
import path from 'node:path';
import type { DB } from '../knex.ts';
import { deleteDocumentVectors } from '../vectorTableManager.ts';
import { getCategoryPath } from './taxonomyRepo.ts';

export interface DocumentSummary {
  id: number;
  title: string;
  source_type: string;
  file_path: string | null;
  source_url: string | null;
  mime_type: string | null;
  sha256: string | null;
  category_id: number | null;
  category_path: string;
  status: string;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  chunk_count: number;
  line_count: number;
  tags: Array<{ id: number; name: string; assigned_by: string }>;
  ai_classification: any | null;
}

export interface DocumentDetail extends DocumentSummary {
  markdown_content: string;
  frontmatter: Record<string, any> | null;
  chunks: Array<{
    id: number;
    chunk_index: number;
    heading_path: string;
    content: string;
    contextual_content: string;
    start_line: number;
    end_line: number;
    token_count: number;
  }>;
}

export async function listDocuments(
  db: DB,
  filters: {
    categoryId?: number | null;
    tagIds?: number[];
    matchAllTags?: boolean;
    sourceType?: string;
    status?: string;
    q?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<{ documents: DocumentSummary[]; total: number }> {
  const hasCategory = filters.categoryId !== null && filters.categoryId !== undefined;
  const tagIds = (filters.tagIds ?? []).filter((id) => Number.isInteger(id) && id > 0);
  const hasTags = tagIds.length > 0;
  const matchAll = Boolean(filters.matchAllTags);

  let candidateIdsSql = `SELECT d.id FROM documents d WHERE 1=1`;
  const bindings: any[] = [];

  if (hasCategory) {
    candidateIdsSql = `
      WITH RECURSIVE cat_tree(id) AS (
        SELECT id FROM categories WHERE id = ?
        UNION ALL
        SELECT c.id FROM categories c INNER JOIN cat_tree ct ON c.parent_id = ct.id
      )
      SELECT d.id FROM documents d
      WHERE d.category_id IN (SELECT id FROM cat_tree)
    `;
    bindings.push(filters.categoryId);
  }

  if (hasTags) {
    const placeholders = tagIds.map(() => '?').join(',');
    candidateIdsSql += `
      AND d.id IN (
        SELECT dt.document_id FROM document_tags dt
        WHERE dt.tag_id IN (${placeholders})
        GROUP BY dt.document_id
        ${matchAll ? `HAVING COUNT(DISTINCT dt.tag_id) = ${tagIds.length}` : ''}
      )
    `;
    bindings.push(...tagIds);
  }

  if (filters.sourceType) {
    candidateIdsSql += ` AND d.source_type = ?`;
    bindings.push(filters.sourceType);
  }

  if (filters.status) {
    candidateIdsSql += ` AND d.status = ?`;
    bindings.push(filters.status);
  }

  if (filters.q && filters.q.trim()) {
    const like = `%${filters.q.trim()}%`;
    candidateIdsSql += ` AND (d.title LIKE ? OR d.markdown_content LIKE ?)`;
    bindings.push(like, like);
  }

  const matchedIdsRows = (await db.raw(candidateIdsSql, bindings)) as Array<{ id: number }>;
  const matchedIds = matchedIdsRows.map((r) => r.id);
  const total = matchedIds.length;

  if (total === 0) {
    return { documents: [], total: 0 };
  }

  const limit = filters.limit ?? 50;
  const offset = filters.offset ?? 0;

  const docs = (await db('documents as d')
    .whereIn('d.id', matchedIds)
    .select(
      'd.id',
      'd.title',
      'd.source_type',
      'd.file_path',
      'd.source_url',
      'd.mime_type',
      'd.sha256',
      'd.category_id',
      'd.status',
      'd.error_message',
      'd.ai_classification_json',
      'd.created_at',
      'd.updated_at',
      db.raw('(SELECT COUNT(*) FROM chunks c WHERE c.document_id = d.id) as chunk_count'),
      db.raw(
        "(LENGTH(d.markdown_content) - LENGTH(REPLACE(d.markdown_content, CHAR(10), '')) + 1) as line_count",
      ),
    )
    .orderBy('d.updated_at', 'desc')
    .orderBy('d.id', 'desc')
    .limit(limit)
    .offset(offset)) as any[];

  const docIds = docs.map((d) => d.id);
  const tagLinks = (await db('document_tags as dt')
    .join('tags as t', 't.id', 'dt.tag_id')
    .whereIn('dt.document_id', docIds)
    .select('dt.document_id', 't.id', 't.name', 'dt.assigned_by')
    .orderBy('t.name', 'asc')) as Array<{
    document_id: number;
    id: number;
    name: string;
    assigned_by: string;
  }>;

  const tagsByDoc = new Map<number, Array<{ id: number; name: string; assigned_by: string }>>();
  for (const link of tagLinks) {
    if (!tagsByDoc.has(link.document_id)) tagsByDoc.set(link.document_id, []);
    tagsByDoc.get(link.document_id)!.push({
      id: link.id,
      name: link.name,
      assigned_by: link.assigned_by,
    });
  }

  const categoryPathCache = new Map<number, string>();
  const documents: DocumentSummary[] = [];

  for (const d of docs) {
    let categoryPath = '';
    if (d.category_id) {
      if (!categoryPathCache.has(d.category_id)) {
        categoryPathCache.set(d.category_id, await getCategoryPath(db, d.category_id));
      }
      categoryPath = categoryPathCache.get(d.category_id)!;
    }

    documents.push({
      id: d.id,
      title: d.title,
      source_type: d.source_type,
      file_path: d.file_path,
      source_url: d.source_url,
      mime_type: d.mime_type,
      sha256: d.sha256,
      category_id: d.category_id,
      category_path: categoryPath,
      status: d.status,
      error_message: d.error_message,
      created_at: d.created_at,
      updated_at: d.updated_at,
      chunk_count: Number(d.chunk_count || 0),
      line_count: Number(d.line_count || 1),
      tags: tagsByDoc.get(d.id) ?? [],
      ai_classification: d.ai_classification_json ? JSON.parse(d.ai_classification_json) : null,
    });
  }

  return { documents, total };
}

export async function getDocumentById(db: DB, id: number): Promise<DocumentDetail | null> {
  const doc = await db('documents').where({ id }).first();
  if (!doc) return null;

  const categoryPath = doc.category_id ? await getCategoryPath(db, doc.category_id) : '';
  const tags = (await db('document_tags as dt')
    .join('tags as t', 't.id', 'dt.tag_id')
    .where('dt.document_id', id)
    .select('t.id', 't.name', 'dt.assigned_by')
    .orderBy('t.name', 'asc')) as Array<{ id: number; name: string; assigned_by: string }>;

  const chunks = (await db('chunks')
    .where({ document_id: id })
    .orderBy('chunk_index', 'asc')
    .select(
      'id',
      'chunk_index',
      'heading_path',
      'content',
      'contextual_content',
      'start_line',
      'end_line',
      'token_count',
    )) as DocumentDetail['chunks'];

  const lines = String(doc.markdown_content ?? '').split('\n');

  return {
    id: doc.id,
    title: doc.title,
    source_type: doc.source_type,
    file_path: doc.file_path,
    source_url: doc.source_url,
    mime_type: doc.mime_type,
    sha256: doc.sha256,
    category_id: doc.category_id,
    category_path: categoryPath,
    status: doc.status,
    error_message: doc.error_message,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
    chunk_count: chunks.length,
    line_count: lines.length,
    tags,
    ai_classification: doc.ai_classification_json ? JSON.parse(doc.ai_classification_json) : null,
    markdown_content: doc.markdown_content,
    frontmatter: doc.frontmatter_json ? JSON.parse(doc.frontmatter_json) : null,
    chunks,
  };
}

export async function getDocumentLines(
  db: DB,
  id: number,
  startLine?: number,
  endLine?: number,
): Promise<{
  documentId: number;
  title: string;
  totalLines: number;
  startLine: number;
  endLine: number;
  lines: Array<{ lineNumber: number; text: string }>;
} | null> {
  const doc = await db('documents').where({ id }).select('id', 'title', 'markdown_content').first();
  if (!doc) return null;

  const allLines = String(doc.markdown_content ?? '').split('\n');
  const totalLines = allLines.length;
  const start = Math.max(1, startLine ?? 1);
  const end = Math.min(totalLines, endLine ?? totalLines);

  const lines: Array<{ lineNumber: number; text: string }> = [];
  for (let ln = start; ln <= end; ln++) {
    lines.push({ lineNumber: ln, text: allLines[ln - 1] ?? '' });
  }

  return {
    documentId: doc.id,
    title: doc.title,
    totalLines,
    startLine: start,
    endLine: end,
    lines,
  };
}

export async function deleteDocument(db: DB, id: number, uploadsDir?: string): Promise<boolean> {
  const doc = await db('documents').where({ id }).first();
  if (!doc) return false;

  await deleteDocumentVectors(db, id);
  await db('documents').where({ id }).delete();

  if (doc.file_path && uploadsDir) {
    const resolvedBase = path.resolve(uploadsDir);
    const resolvedFile = path.resolve(doc.file_path);
    if (resolvedFile.startsWith(resolvedBase + path.sep)) {
      await fs.unlink(resolvedFile).catch(() => {});
    }
  }

  return true;
}
