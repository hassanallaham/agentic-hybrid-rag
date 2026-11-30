import { z } from 'zod';
import type { DB } from '../db/knex.ts';
import { getDocumentLines } from '../db/repositories/documentRepo.ts';
import { getSettings } from '../db/repositories/settingsRepo.ts';
import {
  createCategory,
  getCategoryTreeWithCounts,
  listTagsWithCounts,
  setDocumentTaxonomy,
} from '../db/repositories/taxonomyRepo.ts';
import { ingestPost } from '../ingestion/pipeline.ts';
import { createEmbedder } from '../providers/embed.factory.ts';
import { classifyDocumentWithAgent } from './classifier.agent.ts';
import { hybridSearch } from './hybrid.search.ts';

export const AGENT_TOOL_SCHEMAS = [
  {
    name: 'search_knowledge_base',
    description:
      'Execute hybrid semantic (sqlite-vec) + keyword (FTS5 BM25) RRF search with optional recursive category branch and multi-tag filtering.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        categoryId: { type: 'number', nullable: true },
        tagIds: { type: 'array', items: { type: 'number' } },
        matchAllTags: { type: 'boolean' },
        topK: { type: 'number' },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_document_lines',
    description: 'Read exact 1-based line range from an indexed document.',
    parameters: {
      type: 'object',
      properties: {
        documentId: { type: 'number' },
        startLine: { type: 'number' },
        endLine: { type: 'number' },
      },
      required: ['documentId'],
    },
  },
  {
    name: 'create_or_update_post',
    description: 'Create or update a Markdown knowledge post and immediately chunk & embed it.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'number', nullable: true },
        title: { type: 'string' },
        markdownContent: { type: 'string' },
        categoryId: { type: 'number', nullable: true },
        tagNames: { type: 'array', items: { type: 'string' } },
        autoClassify: { type: 'boolean' },
      },
      required: ['title', 'markdownContent'],
    },
  },
  {
    name: 'list_categories_and_tags',
    description: 'Return the hierarchical category tree and tag list.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'create_category',
    description: 'Create a new category under an optional parentId (enforces branch uniqueness).',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        parentId: { type: 'number', nullable: true },
      },
      required: ['name'],
    },
  },
  {
    name: 'assign_document_taxonomy',
    description: 'Assign a single category and multiple tags to a document.',
    parameters: {
      type: 'object',
      properties: {
        documentId: { type: 'number' },
        categoryId: { type: 'number', nullable: true },
        tagNames: { type: 'array', items: { type: 'string' } },
      },
      required: ['documentId'],
    },
  },
  {
    name: 'auto_classify_document',
    description: 'Ask the built-in AI classifier agent to categorize and tag a document.',
    parameters: {
      type: 'object',
      properties: {
        documentId: { type: 'number' },
        apply: { type: 'boolean' },
      },
      required: ['documentId'],
    },
  },
];

export async function executeAgentTool(
  db: DB,
  toolName: string,
  rawArgs: unknown,
): Promise<unknown> {
  const settings = await getSettings(db);

  switch (toolName) {
    case 'search_knowledge_base': {
      const args = z
        .object({
          query: z.string().min(1),
          categoryId: z.number().nullable().optional(),
          tagIds: z.array(z.number()).optional(),
          matchAllTags: z.boolean().optional(),
          topK: z.number().int().min(1).max(30).optional(),
        })
        .parse(rawArgs);

      const embedder = createEmbedder(settings);
      let queryEmbedding: number[] | null = null;
      try {
        queryEmbedding = await embedder.embed(args.query);
      } catch {
        queryEmbedding = null;
      }

      return hybridSearch(db, {
        queryText: args.query,
        queryEmbedding,
        categoryId: args.categoryId ?? null,
        tagIds: args.tagIds ?? [],
        matchAllTags: args.matchAllTags ?? false,
        topK: args.topK ?? settings.agent.topK,
      });
    }

    case 'read_document_lines': {
      const args = z
        .object({
          documentId: z.number().int().positive(),
          startLine: z.number().int().positive().optional(),
          endLine: z.number().int().positive().optional(),
        })
        .parse(rawArgs);
      const result = await getDocumentLines(db, args.documentId, args.startLine, args.endLine);
      if (!result) throw new Error(`Document ${args.documentId} not found.`);
      return result;
    }

    case 'create_or_update_post': {
      const args = z
        .object({
          id: z.number().int().positive().nullable().optional(),
          title: z.string().min(1),
          markdownContent: z.string().min(1),
          categoryId: z.number().int().positive().nullable().optional(),
          tagNames: z.array(z.string()).optional(),
          autoClassify: z.boolean().optional(),
        })
        .parse(rawArgs);

      return ingestPost(db, {
        id: args.id ?? undefined,
        title: args.title,
        markdownContent: args.markdownContent,
        categoryId: args.categoryId,
        tagNames: args.tagNames,
        autoClassify: args.autoClassify,
      });
    }

    case 'list_categories_and_tags': {
      const [categories, tags] = await Promise.all([
        getCategoryTreeWithCounts(db),
        listTagsWithCounts(db),
      ]);
      return { categories, tags };
    }

    case 'create_category': {
      const args = z
        .object({
          name: z.string().min(1),
          parentId: z.number().int().positive().nullable().optional(),
        })
        .parse(rawArgs);
      return createCategory(db, args.name, args.parentId ?? null);
    }

    case 'assign_document_taxonomy': {
      const args = z
        .object({
          documentId: z.number().int().positive(),
          categoryId: z.number().int().positive().nullable().optional(),
          tagNames: z.array(z.string()).optional(),
        })
        .parse(rawArgs);
      await setDocumentTaxonomy(db, args.documentId, {
        categoryId: args.categoryId,
        tagNames: args.tagNames,
        assignedBy: 'agent',
      });
      return { ok: true, documentId: args.documentId };
    }

    case 'auto_classify_document': {
      const args = z
        .object({
          documentId: z.number().int().positive(),
          apply: z.boolean().optional(),
        })
        .parse(rawArgs);
      return classifyDocumentWithAgent(db, settings, args.documentId, {
        apply: args.apply ?? true,
      });
    }

    default:
      throw new Error(`Unknown agent tool: ${toolName}`);
  }
}
