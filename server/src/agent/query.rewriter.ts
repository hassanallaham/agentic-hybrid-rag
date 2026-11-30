import { z } from 'zod';
import type { AppSettings } from '../db/repositories/settingsRepo.ts';
import { getEffectiveUtilityConfig, getUtilityLlm } from '../providers/llm.factory.ts';
import { generateStructuredObject } from '../providers/structured.ts';

const RewriteSchema = z.object({
  reasoning: z.string(),
  subQueries: z.array(z.string()),
});

export interface RewriteResult {
  reasoning: string;
  subQueries: string[];
}

export async function rewriteQueries(
  settings: AppSettings,
  question: string,
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
  opts: {
    iteration?: number;
    previousQueries?: string[];
    refinedHint?: string | null;
    abortSignal?: AbortSignal;
  } = {},
): Promise<RewriteResult> {
  const utilityCfg = getEffectiveUtilityConfig(settings);
  const model = getUtilityLlm(settings);

  const historySummary =
    history.length > 0
      ? history
          .slice(-4)
          .map((m) => `${m.role.toUpperCase()}: ${m.content.slice(0, 300)}`)
          .join('\n')
      : 'None';

  const prompt = [
    'TASK:REWRITE_QUERY',
    'You are a search query expansion specialist for a hybrid vector + FTS5 keyword RAG database.',
    'Produce 2 to 3 complementary search sub-queries: one broad conceptual query and one keyword/entity-focused query.',
    `ITERATION: ${opts.iteration ?? 1}`,
    `CONVERSATION_HISTORY:\n${historySummary}`,
    `USER_QUESTION: ${question}`,
    `PREVIOUS_QUERIES: ${(opts.previousQueries ?? []).join(' | ') || 'none'}`,
    `REFINED_HINT: ${opts.refinedHint ?? 'none'}`,
  ].join('\n\n');

  try {
    const output = await generateStructuredObject({
      model,
      schema: RewriteSchema,
      schemaHint: '{"reasoning": "string", "subQueries": ["query 1", "query 2"]}',
      prompt,
      disableReasoning: Boolean(utilityCfg.disableReasoning),
      abortSignal: opts.abortSignal,
    });

    const cleaned = Array.from(
      new Set(output.subQueries.map((s) => s.trim()).filter(Boolean)),
    ).slice(0, 3);

    return {
      reasoning: output.reasoning,
      subQueries: cleaned.length > 0 ? cleaned : [question],
    };
  } catch (err: any) {
    if (err instanceof SyntaxError || err?.name === 'ZodError') {
      return {
        reasoning: 'Fallback to direct user question after malformed rewrite JSON.',
        subQueries: [question],
      };
    }
    throw err;
  }
}
