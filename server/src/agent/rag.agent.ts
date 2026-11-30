import { stepCountIs, streamText, tool } from 'ai';
import { z } from 'zod';
import type { DB } from '../db/knex.ts';
import {
  addMessage,
  createConversation,
  getConversationWithMessages,
} from '../db/repositories/chatRepo.ts';
import { getDocumentLines } from '../db/repositories/documentRepo.ts';
import type { AppSettings } from '../db/repositories/settingsRepo.ts';
import {
  getCategoryTreeWithCounts,
  listTagsWithCounts,
} from '../db/repositories/taxonomyRepo.ts';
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
  | {
      event: 'tool_call';
      data: {
        toolCallId: string;
        toolName: string;
        input: unknown;
        iteration: number;
        phase: 'retrieval' | 'synthesis';
      };
    }
  | {
      event: 'tool_result';
      data: {
        toolCallId: string;
        toolName: string;
        output: unknown;
        isError?: boolean;
        iteration: number;
        phase: 'retrieval' | 'synthesis';
      };
    }
  | { event: 'reasoning'; data: { text: string } }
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

/**
 * Splits inline `<think>...</think>` blocks emitted by local reasoners (e.g. DeepSeek-R1, QwQ)
 * into reasoning vs answer text streams while safely handling partial tags across token chunks.
 */
function createThinkTagSplitter(
  onReasoning: (text: string) => void,
  onAnswer: (text: string) => void,
) {
  let inThink = false;
  let pending = '';
  let emittedAnswer = false;

  const emitAnswerClean = (chunk: string) => {
    const out = !emittedAnswer ? chunk.replace(/^\s+/, '') : chunk;
    if (out.length > 0) {
      emittedAnswer = true;
      onAnswer(out);
    }
  };

  const trailingPrefixLen = (buf: string, tag: string): number => {
    const maxCheck = Math.min(buf.length, tag.length - 1);
    for (let len = maxCheck; len > 0; len--) {
      if (tag.startsWith(buf.slice(-len).toLowerCase())) {
        return len;
      }
    }
    return 0;
  };

  return {
    push(delta: string) {
      pending += delta;
      while (pending.length > 0) {
        if (!inThink) {
          const idx = pending.toLowerCase().indexOf('<think>');
          if (idx !== -1) {
            if (idx > 0) emitAnswerClean(pending.slice(0, idx));
            pending = pending.slice(idx + '<think>'.length);
            inThink = true;
            continue;
          }
          const hold = trailingPrefixLen(pending, '<think>');
          const safeLen = pending.length - hold;
          if (safeLen > 0) {
            emitAnswerClean(pending.slice(0, safeLen));
            pending = pending.slice(safeLen);
          }
          break;
        } else {
          const idx = pending.toLowerCase().indexOf('</think>');
          if (idx !== -1) {
            if (idx > 0) onReasoning(pending.slice(0, idx));
            pending = pending.slice(idx + '</think>'.length);
            inThink = false;
            continue;
          }
          const hold = trailingPrefixLen(pending, '</think>');
          const safeLen = pending.length - hold;
          if (safeLen > 0) {
            onReasoning(pending.slice(0, safeLen));
            pending = pending.slice(safeLen);
          }
          break;
        }
      }
    },
    flush() {
      if (pending.length > 0) {
        if (inThink) onReasoning(pending);
        else emitAnswerClean(pending);
        pending = '';
      }
    },
  };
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

  const emitToolCall = (
    toolCallId: string,
    toolName: string,
    toolInput: unknown,
    iteration: number,
    phase: 'retrieval' | 'synthesis',
  ) => {
    emit({
      event: 'tool_call',
      data: { toolCallId, toolName, input: toolInput, iteration, phase },
    });
    trace.push({
      step: 'tool_call',
      iteration,
      phase,
      toolCallId,
      toolName,
      input: toolInput,
    });
  };

  const emitToolResult = (
    toolCallId: string,
    toolName: string,
    toolOutput: unknown,
    iteration: number,
    phase: 'retrieval' | 'synthesis',
    isError = false,
  ) => {
    emit({
      event: 'tool_result',
      data: { toolCallId, toolName, output: toolOutput, isError, iteration, phase },
    });
    trace.push({
      step: 'tool_result',
      iteration,
      phase,
      toolCallId,
      toolName,
      output: toolOutput,
      isError,
    });
  };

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

      const rewriteToolId = `iter-${iteration}-rewrite`;
      emitToolCall(
        rewriteToolId,
        'rewrite_query',
        {
          question,
          iteration,
          previousQueries: Array.from(visitedQueries),
          refinedHint,
        },
        iteration,
        'retrieval',
      );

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

      emitToolResult(
        rewriteToolId,
        'rewrite_query',
        { subQueries: novelQueries, reasoning: rewrite.reasoning },
        iteration,
        'retrieval',
      );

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

      const searchToolId = `iter-${iteration}-search`;
      emitToolCall(
        searchToolId,
        'hybrid_search',
        {
          queries: novelQueries,
          categoryId: filters?.categoryId ?? null,
          tagIds: filters?.tagIds ?? [],
          matchAllTags: filters?.matchAllTags ?? false,
          topK: Math.max(topK, 15),
        },
        iteration,
        'retrieval',
      );

      let embeddings: number[][] = [];
      try {
        embeddings = await embedder.embedMany(novelQueries);
      } catch {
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

      const topSearchPreview = Array.from(chunkMap.values())
        .sort((a, b) => b.rrfScore - a.rrfScore)
        .slice(0, 6)
        .map((c) => ({
          chunkId: c.chunkId,
          documentId: c.documentId,
          title: c.documentTitle,
          lines: `${c.startLine}-${c.endLine}`,
          score: Number(c.rrfScore.toFixed(4)),
        }));

      emitToolResult(
        searchToolId,
        'hybrid_search',
        {
          totalPool: chunkMap.size,
          newChunks,
          topHits: topSearchPreview,
        },
        iteration,
        'retrieval',
      );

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
        const rerankToolId = `iter-${iteration}-rerank`;
        emitToolCall(
          rerankToolId,
          'rerank_candidates',
          {
            provider: settings.reranker.provider,
            candidateCount: topForRerank.length,
          },
          iteration,
          'retrieval',
        );

        const reranked = await rerankCandidates(
          settings,
          question,
          topForRerank.map((c) => ({ chunkId: c.chunkId, content: c.content, rrfScore: c.rrfScore })),
        );

        const scoreById = new Map(reranked.map((r) => [r.chunkId, r.rerankScore]));
        rankedChunks = topForRerank
          .map((c) => ({ ...c, rrfScore: scoreById.get(c.chunkId) ?? c.rrfScore }))
          .sort((a, b) => b.rrfScore - a.rrfScore);

        emitToolResult(
          rerankToolId,
          'rerank_candidates',
          {
            topRanked: rankedChunks.slice(0, 5).map((c) => ({
              chunkId: c.chunkId,
              title: c.documentTitle,
              lines: `${c.startLine}-${c.endLine}`,
              score: Number(c.rrfScore.toFixed(4)),
            })),
          },
          iteration,
          'retrieval',
        );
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

      const gradeToolId = `iter-${iteration}-grade`;
      emitToolCall(
        gradeToolId,
        'grade_results',
        {
          question,
          evaluatedChunkIds: evaluationSlice.map((c) => c.chunkId),
        },
        iteration,
        'retrieval',
      );

      const grade = await gradeRetrievedResults(settings, question, evaluationSlice, signal);

      emitToolResult(gradeToolId, 'grade_results', grade, iteration, 'retrieval');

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

    // Step E: Stream Grounded Answer (with Reasoning + Live Synthesis Tool Calls)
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

    const disableReasoning = Boolean(settings.llm.disableReasoning);
    const systemPrompt = [
      'You are an accurate, grounded knowledge assistant.',
      'Answer the user question strictly using the provided sources or verified tool outputs.',
      'Cite every factual claim inline using exact format `[<Title>:<start_line>-<end_line>]` matching the source header (for example: `[architecture.md:42-68]`).',
      'You also have read-only tools (`read_document_lines`, `search_knowledge_base`, `list_categories_and_tags`) if you need surrounding lines or taxonomy details.',
      'If the provided sources do not contain enough evidence to fully answer the question, state clearly what is missing without fabricating facts.',
      ...(disableReasoning
        ? [
            'Respond directly with the final cited answer without internal reasoning, chain-of-thought, or <think> tags. /no_think',
          ]
        : []),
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

    const synthesisTools = {
      read_document_lines: tool({
        description:
          'Read exact 1-based line numbers from an indexed document when you need surrounding context.',
        inputSchema: z.object({
          documentId: z.number().int().positive(),
          startLine: z.number().int().positive().optional(),
          endLine: z.number().int().positive().optional(),
        }),
        execute: async ({ documentId, startLine, endLine }) => {
          const res = await getDocumentLines(db, documentId, startLine, endLine);
          if (!res) return { error: `Document ${documentId} not found.` };
          return res;
        },
      }),
      search_knowledge_base: tool({
        description:
          'Run an extra hybrid semantic + FTS5 keyword search if an entity or concept needs additional verification.',
        inputSchema: z.object({
          query: z.string().min(1),
          topK: z.number().int().min(1).max(15).optional(),
        }),
        execute: async ({ query: qText, topK: extraK }) => {
          let queryEmbedding: number[] | null = null;
          try {
            queryEmbedding = await embedder.embed(qText);
          } catch {
            queryEmbedding = null;
          }
          const hits = await hybridSearch(db, {
            queryText: qText,
            queryEmbedding,
            categoryId: filters?.categoryId ?? null,
            tagIds: filters?.tagIds ?? [],
            matchAllTags: filters?.matchAllTags ?? false,
            topK: extraK ?? 5,
          });
          return hits.map((h) => ({
            chunkId: h.chunkId,
            documentId: h.documentId,
            title: h.documentTitle,
            lines: `${h.startLine}-${h.endLine}`,
            score: Number(h.rrfScore.toFixed(4)),
            excerpt: h.content.slice(0, 400),
          }));
        },
      }),
      list_categories_and_tags: tool({
        description: 'Inspect the hierarchical category tree and tag inventory.',
        inputSchema: z.object({}),
        execute: async () => {
          const [categories, tags] = await Promise.all([
            getCategoryTreeWithCounts(db),
            listTagsWithCounts(db),
          ]);
          return { categories, tags };
        },
      }),
    };

    let fullAnswer = '';
    let fullReasoning = '';

    const runSynthesisStream = async (withTools: boolean, includeReasoningNone = disableReasoning) => {
      const streamResult = streamText({
        model: llm,
        system: systemPrompt,
        messages: [...cleanHistory, { role: 'user' as const, content: userPrompt }],
        ...(withTools ? { tools: synthesisTools, stopWhen: stepCountIs(5) } : {}),
        ...(includeReasoningNone ? { reasoning: 'none' as const } : {}),
        abortSignal: signal,
      });

      const splitter = createThinkTagSplitter(
        (reasoningDelta) => {
          if (disableReasoning) return;
          fullReasoning += reasoningDelta;
          emit({ event: 'reasoning', data: { text: reasoningDelta } });
        },
        (answerDelta) => {
          fullAnswer += answerDelta;
          emit({ event: 'token', data: { text: answerDelta } });
        },
      );

      for await (const part of streamResult.fullStream) {
        if (signal?.aborted) break;

        switch (part.type) {
          case 'reasoning-delta':
            if (part.text && !disableReasoning) {
              fullReasoning += part.text;
              emit({ event: 'reasoning', data: { text: part.text } });
            }
            break;

          case 'tool-call':
            emitToolCall(
              part.toolCallId,
              part.toolName,
              part.input,
              iterationsUsed,
              'synthesis',
            );
            break;

          case 'tool-result':
            emitToolResult(
              part.toolCallId,
              part.toolName,
              part.output,
              iterationsUsed,
              'synthesis',
              false,
            );
            break;

          case 'tool-error':
            emitToolResult(
              part.toolCallId,
              part.toolName,
              formatProviderError(part.error),
              iterationsUsed,
              'synthesis',
              true,
            );
            break;

          case 'text-delta':
            if (part.text) {
              splitter.push(part.text);
            }
            break;

          case 'error':
            throw part.error;
        }
      }

      splitter.flush();
    };

    try {
      await runSynthesisStream(true, disableReasoning);
    } catch (streamErr: any) {
      if (signal?.aborted) throw streamErr;
      // If no answer/reasoning was emitted yet and provider rejected tool declarations or reasoning_effort, retry cleanly
      if (!fullAnswer && !fullReasoning) {
        console.warn(
          '[Synthesis Fallback] Retrying stream without tool declarations after error:',
          formatProviderError(streamErr),
        );
        await runSynthesisStream(false, false);
      } else {
        throw streamErr;
      }
    }

    if (fullReasoning.trim().length > 0) {
      trace.push({
        step: 'reasoning',
        iteration: iterationsUsed,
        text: fullReasoning.trim(),
      });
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
