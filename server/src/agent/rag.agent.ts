import { streamText } from 'ai';
import type { DB } from '../db/knex.ts';
import {
  addMessage,
  createConversation,
  getConversationWithMessages,
} from '../db/repositories/chatRepo.ts';
import type { AppSettings } from '../db/repositories/settingsRepo.ts';
import { createEmbedder } from '../providers/embed.factory.ts';
import { getPrimaryLlm } from '../providers/llm.factory.ts';
import { formatProviderError } from '../providers/structured.ts';
import { rerankCandidates } from '../providers/rerank.provider.ts';
import { hybridSearch, type HydratedSearchChunk } from './hybrid.search.ts';
import { rewriteQueries } from './query.rewriter.ts';
import { gradeRetrievedResults } from './result.grader.ts';

export type AgentSseEvent =
  | { event: 'status'; data: { step: string; iteration: number; message: string } }
  | { event: 'subqueries'; data: { iteration: number; queries: string[]; reasoning: string } }
  | { event: 'search_results'; data: { iteration: number; count: number; newChunks: number } }
  | {
      event: 'grade';
      data: {
        iteration: number;
        isSufficient: boolean;
        confidence: number;
        missingInformation: string | null;
      };
    }
  | { event: 'token'; data: { text: string } }
  | {
      event: 'citations';
      data: {
        citations: Array<{
          chunkId: number;
          documentId: number;
          title: string;
          categoryPath: string;
          startLine: number;
          endLine: number;
          snippet: string;
          score: number;
        }>;
      };
    }
  | {
      event: 'done';
      data: { conversationId: number; messageId: number; iterationsUsed: number };
    }
  | { event: 'error'; data: { code: string; message: string } };

export interface RunAgentRagInput {
  db: DB;
  settings: AppSettings;
  question: string;
  conversationId?: number | null;
  filters?: {
    categoryId?: number | null;
    tagIds?: number[];
    matchAllTags?: boolean;
  };
  options?: {
    useRerank?: boolean;
    maxIterations?: number;
  };
  signal?: AbortSignal;
  emit: (evt: AgentSseEvent) => void;
}

export async function runAgenticRag(input: RunAgentRagInput): Promise<void> {
  const { db, settings, question, filters, options, signal, emit } = input;
  const maxIterations = Math.min(
    5,
    Math.max(1, options?.maxIterations ?? settings.agent.maxIterations ?? 3),
  );
  const topK = settings.agent.topK ?? 8;
  const candidatePool = settings.agent.candidatePool ?? 40;
  const useRerank = options?.useRerank ?? settings.reranker.enabled;

  // 1. Ensure conversation & persist user message
  let conversationId = input.conversationId ?? null;
  let history: Array<{ role: 'user' | 'assistant'; content: string }> = [];

  if (conversationId) {
    const existing = await getConversationWithMessages(db, conversationId);
    if (existing) {
      history = existing.messages.map((m) => ({ role: m.role, content: m.content }));
    } else {
      conversationId = null;
    }
  }

  if (!conversationId) {
    const conv = await createConversation(db, {
      title: question.slice(0, 80),
      filterCategoryId: filters?.categoryId ?? null,
      filterTagIds: filters?.tagIds ?? [],
    });
    conversationId = conv.id;
  }

  await addMessage(db, {
    conversationId,
    role: 'user',
    content: question,
  });

  const trace: any[] = [];
  const embedder = createEmbedder(settings);
  const visitedQueries = new Set<string>();
  const chunkMap = new Map<number, HydratedSearchChunk>();
  let refinedHint: string | null = null;
  let iterationsUsed = 0;

  try {
    for (let iteration = 1; iteration <= maxIterations; iteration++) {
      if (signal?.aborted) throw new Error('Request aborted');
      iterationsUsed = iteration;

      // Step A: Rewrite / Expand query
      emit({
        event: 'status',
        data: {
          step: 'rewriting',
          iteration,
          message:
            iteration === 1
              ? 'Rewriting question into search sub-queries...'
              : `Refining search strategy (iteration ${iteration})...`,
        },
      });

      const rewrite = await rewriteQueries(settings, question, history, {
        iteration,
        previousQueries: Array.from(visitedQueries),
        refinedHint,
        abortSignal: signal,
      });

      const novelQueries = rewrite.subQueries.filter((q) => {
        const key = q.toLowerCase();
        if (visitedQueries.has(key)) return false;
        visitedQueries.add(key);
        return true;
      });

      emit({
        event: 'subqueries',
        data: { iteration, queries: novelQueries, reasoning: rewrite.reasoning },
      });
      trace.push({ step: 'rewrite', iteration, queries: novelQueries, reasoning: rewrite.reasoning });

      if (novelQueries.length === 0) {
        trace.push({ step: 'guardrail_exit', iteration, reason: 'no_novel_queries' });
        break;
      }

      // Step B: Embed sub-queries & execute parallel Hybrid Search
      emit({
        event: 'status',
        data: {
          step: 'searching',
          iteration,
          message: `Searching across ${novelQueries.length} sub-queries...`,
        },
      });

      let embeddings: number[][] = [];
      try {
        embeddings = await embedder.embedMany(novelQueries);
      } catch {
        // Fallback to FTS5-only if embedding endpoint fails transiently
        embeddings = [];
      }

      const searchLists = await Promise.all(
        novelQueries.map((qText, idx) =>
          hybridSearch(db, {
            queryText: qText,
            queryEmbedding: embeddings[idx] ?? null,
            categoryId: filters?.categoryId ?? null,
            tagIds: filters?.tagIds ?? [],
            matchAllTags: filters?.matchAllTags ?? false,
            topK: Math.max(topK, 15),
            candidatePool,
          }),
        ),
      );

      let newChunks = 0;
      for (const list of searchLists) {
        for (const chunk of list) {
          const existing = chunkMap.get(chunk.chunkId);
          if (!existing) {
            chunkMap.set(chunk.chunkId, chunk);
            newChunks++;
          } else if (chunk.rrfScore > existing.rrfScore) {
            chunkMap.set(chunk.chunkId, chunk);
          }
        }
      }

      emit({
        event: 'search_results',
        data: { iteration, count: chunkMap.size, newChunks },
      });
      trace.push({ step: 'search', iteration, totalChunks: chunkMap.size, newChunks });

      if (iteration > 1 && newChunks === 0) {
        trace.push({ step: 'guardrail_exit', iteration, reason: 'zero_new_chunks' });
        break;
      }

      // Step C: Optional Cross-Encoder Rerank
      let rankedChunks = Array.from(chunkMap.values()).sort((a, b) => b.rrfScore - a.rrfScore);
      if (useRerank && rankedChunks.length > 0) {
        emit({
          event: 'status',
          data: {
            step: 'reranking',
            iteration,
            message: `Reranking top ${Math.min(20, rankedChunks.length)} candidates...`,
          },
        });

        const topForRerank = rankedChunks.slice(0, 20);
        const reranked = await rerankCandidates(
          settings,
          question,
          topForRerank.map((c) => ({ chunkId: c.chunkId, content: c.content, rrfScore: c.rrfScore })),
        );

        const scoreById = new Map(reranked.map((r) => [r.chunkId, r.rerankScore]));
        rankedChunks = topForRerank
          .map((c) => ({ ...c, rrfScore: scoreById.get(c.chunkId) ?? c.rrfScore }))
          .sort((a, b) => b.rrfScore - a.rrfScore);
      }

      const evaluationSlice = rankedChunks.slice(0, topK);

      // Step D: Self-Reflective Result Grader
      emit({
        event: 'status',
        data: {
          step: 'grading',
          iteration,
          message: `Evaluating ${evaluationSlice.length} retrieved chunks...`,
        },
      });

      const grade = await gradeRetrievedResults(settings, question, evaluationSlice, signal);
      emit({
        event: 'grade',
        data: {
          iteration,
          isSufficient: grade.isSufficient,
          confidence: grade.confidence,
          missingInformation: grade.missingInformation,
        },
      });
      trace.push({ step: 'grade', iteration, ...grade });

      if (grade.isSufficient || iteration >= maxIterations) {
        break;
      }

      refinedHint = grade.refinedSearchHint || grade.missingInformation || question;
    }

    // Final evidence ordering
    let finalChunks = Array.from(chunkMap.values()).sort((a, b) => b.rrfScore - a.rrfScore);
    if (useRerank && finalChunks.length > 0) {
      const top20 = finalChunks.slice(0, 20);
      const reranked = await rerankCandidates(
        settings,
        question,
        top20.map((c) => ({ chunkId: c.chunkId, content: c.content, rrfScore: c.rrfScore })),
      );
      const mapScores = new Map(reranked.map((r) => [r.chunkId, r.rerankScore]));
      finalChunks = top20
        .map((c) => ({ ...c, rrfScore: mapScores.get(c.chunkId) ?? c.rrfScore }))
        .sort((a, b) => b.rrfScore - a.rrfScore);
    }
    finalChunks = finalChunks.slice(0, topK);

    const citations = finalChunks.map((c) => ({
      chunkId: c.chunkId,
      documentId: c.documentId,
      title: c.documentTitle,
      categoryPath: c.categoryPath,
      startLine: c.startLine,
      endLine: c.endLine,
      snippet: c.content.slice(0, 240),
      score: Number(c.rrfScore.toFixed(4)),
    }));

    emit({ event: 'citations', data: { citations } });

    // Step E: Stream Grounded Answer
    emit({
      event: 'status',
      data: {
        step: 'streaming',
        iteration: iterationsUsed,
        message: 'Synthesizing cited response...',
      },
    });

    const formattedEvidence =
      finalChunks.length > 0
        ? finalChunks
            .map(
              (c) =>
                `[Source: doc_id=${c.documentId} | chunk_id=${c.chunkId} | Title: ${c.documentTitle} | Category: ${c.categoryPath || 'Uncategorized'} | Lines: ${c.startLine}-${c.endLine}]\n${c.content}`,
            )
            .join('\n\n')
        : 'No matching sources found.';

    const systemPrompt = [
      'You are an accurate, grounded knowledge assistant.',
      'Answer the user question strictly using the provided sources.',
      'Cite every factual claim inline using exact format `[<Title>:<start_line>-<end_line>]` matching the source header (for example: `[architecture.md:42-68]`).',
      'If the provided sources do not contain enough evidence to fully answer the question, state clearly what is missing without fabricating facts.',
    ].join(' ');

    const userPrompt = [
      `USER_QUESTION: ${question}`,
      '',
      `RETRIEVED_SOURCES:\n${formattedEvidence}\n---END_SOURCES---`,
    ].join('\n');

    const llm = getPrimaryLlm(settings);
    const cleanHistory = history
      .filter((m) => m.content && m.content.trim().length > 0)
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    const streamResult = streamText({
      model: llm,
      system: systemPrompt,
      messages: [
        ...cleanHistory,
        { role: 'user' as const, content: userPrompt },
      ],
      abortSignal: signal,
    });

    let fullAnswer = '';
    for await (const delta of streamResult.textStream) {
      if (signal?.aborted) break;
      fullAnswer += delta;
      emit({ event: 'token', data: { text: delta } });
    }

    const assistantMsg = await addMessage(db, {
      conversationId,
      role: 'assistant',
      content: fullAnswer,
      citations,
      agentTrace: trace,
    });

    emit({
      event: 'done',
      data: {
        conversationId,
        messageId: assistantMsg.id,
        iterationsUsed,
      },
    });
  } catch (err: any) {
    if (signal?.aborted) return;
    const formatted = formatProviderError(err);
    console.error('[RAG Agent Error]', formatted, err);
    emit({
      event: 'error',
      data: {
        code: 'AGENT_ERROR',
        message: formatted || 'Agentic RAG pipeline failed.',
      },
    });
  }
}
