import { generateText, Output } from 'ai';
import { z } from 'zod';
import type { AppSettings } from '../db/repositories/settingsRepo.ts';
import { getUtilityLlm } from '../providers/llm.factory.ts';
import type { HydratedSearchChunk } from './hybrid.search.ts';

const GradeSchema = z.object({
  isSufficient: z.boolean(),
  confidence: z.number().min(0).max(1),
  relevantChunkIds: z.array(z.number()),
  missingInformation: z.string().nullable(),
  refinedSearchHint: z.string().nullable(),
});

export type GradeResult = z.infer<typeof GradeSchema>;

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

  const res = await generateText({
    model,
    output: Output.object({ schema: GradeSchema }),
    prompt,
    abortSignal,
  });

  return res.output;
}
