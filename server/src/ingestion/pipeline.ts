import fs from 'node:fs/promises';
import type { DB } from '../db/knex.ts';
import { getDocumentById, type DocumentDetail } from '../db/repositories/documentRepo.ts';
import { getSettings } from '../db/repositories/settingsRepo.ts';
import { getCategoryPath, setDocumentTaxonomy } from '../db/repositories/taxonomyRepo.ts';
import {
  deleteDocumentVectors,
  ensureEmbeddingModelTable,
  insertDocumentChunksWithVectors,
  type EmbeddingModelRecord,
} from '../db/vectorTableManager.ts';
import { createEmbedder } from '../providers/embed.factory.ts';
import { sha256Hex } from '../utils/crypto.ts';
import { chunkDocument } from './chunkers/chunker.factory.ts';
import { parseUploadedFile } from './parsers/parser.factory.ts';
import { fetchAndParseWebUrl } from './parsers/web.parser.ts';
import { classifyDocumentWithAgent } from '../agent/classifier.agent.ts';

async function resolveActiveEmbeddingTable(db: DB): Promise<{
  activeModel: EmbeddingModelRecord;
  embedder: ReturnType<typeof createEmbedder>;
}> {
  const settings = await getSettings(db);
  const embedder = createEmbedder(settings);

  // Probe dimensions on first use or reuse registered dimensions
  let dimensions = embedder.expectedDimensions;
  if (!dimensions) {
    const sample = await embedder.embed('dimension probe');
    dimensions = sample.length;
  }

  const activeModel = await ensureEmbeddingModelTable(db, {
    provider: embedder.provider,
    modelName: embedder.modelName,
    dimensions,
    maxTokens: embedder.maxTokens,
    setActive: true,
  });

  return { activeModel, embedder };
}

async function indexDocumentContent(
  db: DB,
  documentId: number,
  opts: {
    title: string;
    sourceType: string;
    markdownContent: string;
    categoryId: number | null;
    autoClassify?: boolean;
  },
): Promise<void> {
  const settings = await getSettings(db);
  const { activeModel, embedder } = await resolveActiveEmbeddingTable(db);
  const categoryPath = opts.categoryId ? await getCategoryPath(db, opts.categoryId) : '';

  const overlapPct = settings.ingestion.chunkOverlapPct ?? 12;
  const maxTokens = activeModel.max_tokens || embedder.maxTokens || 512;
  const overlapTokens = Math.min(128, Math.floor((maxTokens * overlapPct) / 100));

  const chunks = chunkDocument(opts.sourceType, opts.markdownContent, {
    documentTitle: opts.title,
    categoryPath,
    maxTokens,
    overlapTokens,
  });

  // Remove old chunks/vectors if re-indexing an updated post/doc
  await deleteDocumentVectors(db, documentId);
  await db('chunks').where({ document_id: documentId }).delete();

  if (chunks.length > 0) {
    const embeddings = await embedder.embedMany(chunks.map((c) => c.contextualContent));
    await insertDocumentChunksWithVectors(
      db,
      documentId,
      activeModel,
      chunks.map((c, idx) => ({
        ...c,
        embedding: embeddings[idx],
      })),
    );
  }

  await db('documents')
    .where({ id: documentId })
    .update({ status: 'ready', error_message: null, updated_at: db.fn.now() });

  const shouldAutoClassify = opts.autoClassify ?? settings.agent.autoClassifyOnIngest;
  if (shouldAutoClassify) {
    await classifyDocumentWithAgent(db, settings, documentId, {
      apply: settings.agent.autoApplyClassification,
    }).catch(() => {});
  }
}

export async function ingestPost(
  db: DB,
  input: {
    id?: number;
    title: string;
    markdownContent: string;
    categoryId?: number | null;
    tagIds?: number[];
    tagNames?: string[];
    autoClassify?: boolean;
  },
): Promise<DocumentDetail> {
  const cleanTitle = input.title.trim() || 'Untitled Post';
  const normalizedMarkdown = input.markdownContent.replace(/\r\n/g, '\n');
  const sha256 = sha256Hex(normalizedMarkdown);

  let documentId = input.id;

  if (documentId) {
    await db('documents').where({ id: documentId }).update({
      title: cleanTitle,
      markdown_content: normalizedMarkdown,
      sha256,
      status: 'processing',
      updated_at: db.fn.now(),
    });
  } else {
    const [newId] = await db('documents').insert({
      title: cleanTitle,
      source_type: 'post',
      file_path: null,
      source_url: null,
      mime_type: 'text/markdown',
      sha256,
      markdown_content: normalizedMarkdown,
      category_id: input.categoryId ?? null,
      status: 'processing',
    });
    documentId = newId;
  }

  if (
    input.categoryId !== undefined ||
    input.tagIds !== undefined ||
    input.tagNames !== undefined
  ) {
    await setDocumentTaxonomy(db, documentId, {
      categoryId: input.categoryId,
      tagIds: input.tagIds,
      tagNames: input.tagNames,
      assignedBy: 'human',
    });
  }

  try {
    const docRow = await db('documents').where({ id: documentId }).first();
    await indexDocumentContent(db, documentId, {
      title: cleanTitle,
      sourceType: 'post',
      markdownContent: normalizedMarkdown,
      categoryId: docRow.category_id ?? null,
      autoClassify: input.autoClassify,
    });
  } catch (err: any) {
    await db('documents').where({ id: documentId }).update({
      status: 'failed',
      error_message: err?.message || 'Indexing failed',
      updated_at: db.fn.now(),
    });
    throw err;
  }

  return (await getDocumentById(db, documentId))!;
}

export async function ingestUploadedFile(
  db: DB,
  file: {
    path: string;
    originalname: string;
    mimetype: string;
  },
  opts: {
    title?: string;
    categoryId?: number | null;
    tagIds?: number[];
    tagNames?: string[];
    pdfTier?: 'auto' | 'text' | 'vision' | 'ocr';
    autoClassify?: boolean;
  } = {},
): Promise<DocumentDetail> {
  const settings = await getSettings(db);
  const rawBuffer = await fs.readFile(file.path);
  const sha256 = sha256Hex(rawBuffer);

  const parsed = await parseUploadedFile(
    file.path,
    file.mimetype,
    file.originalname,
    settings,
    opts.pdfTier,
  );

  const finalTitle = opts.title?.trim() || parsed.title;
  const fmTags = Array.isArray(parsed.frontmatter?.tags)
    ? parsed.frontmatter!.tags.map(String)
    : [];
  const combinedTagNames = Array.from(new Set([...(opts.tagNames ?? []), ...fmTags]));

  const [documentId] = await db('documents').insert({
    title: finalTitle,
    source_type: parsed.sourceType,
    file_path: file.path,
    source_url: null,
    mime_type: file.mimetype,
    sha256,
    markdown_content: parsed.markdownContent,
    frontmatter_json: parsed.frontmatter ? JSON.stringify(parsed.frontmatter) : null,
    category_id: opts.categoryId ?? null,
    status: 'processing',
  });

  if (opts.categoryId !== undefined || opts.tagIds !== undefined || combinedTagNames.length > 0) {
    await setDocumentTaxonomy(db, documentId, {
      categoryId: opts.categoryId,
      tagIds: opts.tagIds,
      tagNames: combinedTagNames,
      assignedBy: 'human',
    });
  }

  try {
    await indexDocumentContent(db, documentId, {
      title: finalTitle,
      sourceType: parsed.sourceType,
      markdownContent: parsed.markdownContent,
      categoryId: opts.categoryId ?? null,
      autoClassify: opts.autoClassify,
    });
  } catch (err: any) {
    await db('documents').where({ id: documentId }).update({
      status: 'failed',
      error_message: err?.message || 'File indexing failed',
      updated_at: db.fn.now(),
    });
    throw err;
  }

  return (await getDocumentById(db, documentId))!;
}

export async function ingestWebUrl(
  db: DB,
  opts: {
    url: string;
    title?: string;
    categoryId?: number | null;
    tagIds?: number[];
    tagNames?: string[];
    autoClassify?: boolean;
  },
): Promise<DocumentDetail> {
  const parsed = await fetchAndParseWebUrl(opts.url, opts.title);
  const sha256 = sha256Hex(parsed.markdownContent);

  const [documentId] = await db('documents').insert({
    title: parsed.title,
    source_type: 'html',
    file_path: null,
    source_url: opts.url,
    mime_type: 'text/html',
    sha256,
    markdown_content: parsed.markdownContent,
    frontmatter_json: parsed.frontmatter ? JSON.stringify(parsed.frontmatter) : null,
    category_id: opts.categoryId ?? null,
    status: 'processing',
  });

  if (opts.categoryId !== undefined || opts.tagIds !== undefined || opts.tagNames !== undefined) {
    await setDocumentTaxonomy(db, documentId, {
      categoryId: opts.categoryId,
      tagIds: opts.tagIds,
      tagNames: opts.tagNames,
      assignedBy: 'human',
    });
  }

  try {
    await indexDocumentContent(db, documentId, {
      title: parsed.title,
      sourceType: 'html',
      markdownContent: parsed.markdownContent,
      categoryId: opts.categoryId ?? null,
      autoClassify: opts.autoClassify,
    });
  } catch (err: any) {
    await db('documents').where({ id: documentId }).update({
      status: 'failed',
      error_message: err?.message || 'Web URL indexing failed',
      updated_at: db.fn.now(),
    });
    throw err;
  }

  return (await getDocumentById(db, documentId))!;
}
