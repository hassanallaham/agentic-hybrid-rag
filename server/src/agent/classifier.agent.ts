import { z } from 'zod';
import type { DB } from '../db/knex.ts';
import type { AppSettings } from '../db/repositories/settingsRepo.ts';
import {
  createCategory,
  listFlatCategoriesWithPaths,
  listTagsWithCounts,
  setDocumentTaxonomy,
} from '../db/repositories/taxonomyRepo.ts';
import { getEffectiveUtilityConfig, getUtilityLlm } from '../providers/llm.factory.ts';
import { generateStructuredObject } from '../providers/structured.ts';

const ClassificationSchema = z.object({
  selectedCategoryId: z.number().nullable(),
  proposedNewCategory: z
    .object({
      name: z.string(),
      parentId: z.number().nullable(),
    })
    .nullable(),
  existingTagNames: z.array(z.string()),
  newTagNames: z.array(z.string()),
  rationale: z.string(),
});

export interface ClassificationOutcome {
  applied: boolean;
  categoryId: number | null;
  categoryPath: string;
  tags: string[];
  rationale: string;
  suggestion: z.infer<typeof ClassificationSchema>;
}

export async function classifyDocumentWithAgent(
  db: DB,
  settings: AppSettings,
  documentId: number,
  opts: { apply?: boolean } = {},
): Promise<ClassificationOutcome> {
  const doc = await db('documents').where({ id: documentId }).first();
  if (!doc) {
    throw new Error(`Document ${documentId} not found.`);
  }

  const categories = await listFlatCategoriesWithPaths(db);
  const existingTags = await listTagsWithCounts(db);
  const sampleChunks = (await db('chunks')
    .where({ document_id: documentId })
    .orderBy('chunk_index', 'asc')
    .limit(4)
    .select('content')) as Array<{ content: string }>;

  const sampleText =
    sampleChunks.length > 0
      ? sampleChunks.map((c) => c.content).join('\n\n')
      : String(doc.markdown_content).slice(0, 3000);

  const catLines =
    categories.length > 0
      ? categories.map((c) => `- id=${c.id} | path=${c.path}`).join('\n')
      : '(No categories yet)';

  const tagLines =
    existingTags.length > 0 ? existingTags.map((t) => t.name).join(', ') : '(No tags yet)';

  const prompt = [
    'TASK:CLASSIFY_DOCUMENT',
    'Assign the single best category (prefer an existing category ID from AVAILABLE_CATEGORIES, or propose one new category if none fits) and 2 to 5 concise lowercase tags.',
    'Respect hierarchical branch uniqueness: never propose a category name that already exists in its target ancestor branch.',
    `AVAILABLE_CATEGORIES:\n${catLines}`,
    `AVAILABLE_TAGS:\n${tagLines}`,
    `DOCUMENT_SAMPLE:\nTitle: ${doc.title}\nSourceType: ${doc.source_type}\n\n${sampleText.slice(0, 3500)}`,
  ].join('\n\n');

  const utilityCfg = getEffectiveUtilityConfig(settings);
  const model = getUtilityLlm(settings);
  const suggestion = await generateStructuredObject({
    model,
    schema: ClassificationSchema,
    schemaHint:
      '{"selectedCategoryId": number | null, "proposedNewCategory": {"name": string, "parentId": number | null} | null, "existingTagNames": string[], "newTagNames": string[], "rationale": string}',
    prompt,
    disableReasoning: Boolean(utilityCfg.disableReasoning),
  });
  let resolvedCategoryId: number | null = suggestion.selectedCategoryId;

  // Validate selectedCategoryId exists
  if (resolvedCategoryId !== null && !categories.some((c) => c.id === resolvedCategoryId)) {
    resolvedCategoryId = null;
  }

  const combinedTags = Array.from(
    new Set(
      [...suggestion.existingTagNames, ...suggestion.newTagNames]
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
    ),
  ).slice(0, 6);

  const shouldApply = opts.apply ?? settings.agent.autoApplyClassification;

  if (shouldApply) {
    if (resolvedCategoryId === null && suggestion.proposedNewCategory?.name) {
      try {
        const created = await createCategory(
          db,
          suggestion.proposedNewCategory.name,
          suggestion.proposedNewCategory.parentId ?? null,
        );
        resolvedCategoryId = created.id;
      } catch {
        // If branch uniqueness or parent validation rejects, keep null safely
        resolvedCategoryId = null;
      }
    }

    await setDocumentTaxonomy(db, documentId, {
      categoryId: resolvedCategoryId,
      tagNames: combinedTags,
      assignedBy: 'agent',
    });
  }

  const updatedCats = await listFlatCategoriesWithPaths(db);
  const matchedCat = updatedCats.find((c) => c.id === resolvedCategoryId);

  const outcome: ClassificationOutcome = {
    applied: shouldApply,
    categoryId: resolvedCategoryId,
    categoryPath: matchedCat?.path ?? '',
    tags: combinedTags,
    rationale: suggestion.rationale,
    suggestion,
  };

  await db('documents')
    .where({ id: documentId })
    .update({
      ai_classification_json: JSON.stringify(outcome),
      updated_at: db.fn.now(),
    });

  return outcome;
}
