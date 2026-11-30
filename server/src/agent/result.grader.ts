import { z } from 'zod';
import type { AppSettings } from '../db/repositories/settingsRepo.ts';
import { getEffectiveUtilityConfig, getUtilityLlm } from '../providers/llm.factory.ts';
import { generateStructuredObject } from '../providers/structured.ts';
import type { HydratedSearchChunk } from './hybrid.search.ts';

const GradeSchema = z.object({
  isSufficient: z.boolean(),
  confidence: z.number(),
  relevantChunkIds: z.array(z.number()),
  missingInformation: z.string().nullable().optional(),
  refinedSearchHint: z.string().nullable().optional(),
});

export interface GradeResult {
  isSufficient: boolean;
  confidence: number;
  relevantChunkIds: number[];
  missingInformation: string | null;
  refinedSearchHint: string | null;
}

export async function gradeRetrievedResults(
  settings: AppSettings,
  question: string,
  chunks: HydratedSearchChunk[],
  abortSignal?: AbortSignal,
): Promise<GradeResult> {
  if (chunks.length === 0) {
    return {
      isSufficient: false,
      confidence: 0,
      relevantChunkIds: [],
      missingInformation: 'No candidate chunks matched the query and active filters.',
      refinedSearchHint: question,
    };
  }

  const utilityCfg = getEffectiveUtilityConfig(settings);
  const model = getUtilityLlm(settings);
  const formattedSources = chunks
    .map(
      (c) =>
        `[Source: doc_id=${c.documentId} | chunk_id=${c.chunkId} | Title: ${c.documentTitle} | Category: ${c.categoryPath || 'Uncategorized'} | Lines: ${c.startLine}-${c.endLine}]\n${c.content.slice(0, 1200)}`,
    )
    .join('\n\n');

  const prompt = [
    'TASK:GRADE_RESULTS',
    'Evaluate whether the retrieved chunks contain sufficient concrete evidence to accurately answer the user question.',
    'If insufficient, identify what is missing and provide a concise refinedSearchHint for the next retrieval iteration.',
    `USER_QUESTION: ${question}`,
    `RETRIEVED_SOURCES:\n${formattedSources}\n---END_SOURCES---`,
  ].join('\n\n');

  const output = await generateStructuredObject({
    model,
    schema: GradeSchema,
    schemaHint:
      '{"isSufficient": boolean, "confidence": number (0..1), "relevantChunkIds": number[], "missingInformation": string | null, "refinedSearchHint": string | null}',
    prompt,
    disableReasoning: Boolean(utilityCfg.disableReasoning),
    abortSignal,
  });

  return {
    isSufficient: Boolean(output.isSufficient),
    confidence: Math.min(1, Math.max(0, Number(output.confidence) || 0)),
    relevantChunkIds: Array.isArray(output.relevantChunkIds) ? output.relevantChunkIds : [],
    missingInformation: output.missingInformation ?? null,
    refinedSearchHint: output.refinedSearchHint ?? null,
  };
}
