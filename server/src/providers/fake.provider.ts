import {
  MockEmbeddingModelV4,
  MockLanguageModelV4,
} from 'ai/test';
import type {
  LanguageModelV4CallOptions,
  LanguageModelV4StreamPart,
} from '@ai-sdk/provider';

/**
 * Deterministic feature-hashing + n-gram embedding generator for dev/testing.
 * Produces unit-normalized vectors of any requested dimension so cosine similarity
 * faithfully reflects lexical and subword overlap without network calls.
 */
export function computeDeterministicEmbedding(text: string, dimensions = 384): number[] {
  const vec = new Float64Array(dimensions);
  const normalized = (text || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ');
  const tokens = normalized.split(/\s+/).filter(Boolean);

  if (tokens.length === 0) {
    vec[0] = 1;
    return Array.from(vec);
  }

  const hashAndAdd = (feature: string, weight: number) => {
    let h1 = 2166136261;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < feature.length; i++) {
      const ch = feature.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 16777619);
      h2 ^= ch + ((h2 << 5) + (h2 >>> 2));
    }
    const idx1 = Math.abs(h1) % dimensions;
    const idx2 = Math.abs(h2) % dimensions;
    const sign1 = (h1 & 1) === 0 ? 1 : -1;
    const sign2 = (h2 & 1) === 0 ? 1 : -1;
    vec[idx1] += sign1 * weight;
    vec[idx2] += sign2 * weight * 0.5;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    hashAndAdd(`w:${tok}`, 1.0);
    // Character trigrams for partial/morphological similarity
    for (let j = 0; j <= tok.length - 3; j++) {
      hashAndAdd(`g3:${tok.slice(j, j + 3)}`, 0.35);
    }
    // Word bigrams
    if (i + 1 < tokens.length) {
      hashAndAdd(`b:${tok}_${tokens[i + 1]}`, 0.7);
    }
  }

  // L2 normalize
  let normSq = 0;
  for (let i = 0; i < dimensions; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq) || 1;
  const out = new Array<number>(dimensions);
  for (let i = 0; i < dimensions; i++) {
    out[i] = vec[i] / norm;
  }
  return out;
}

export class FakeEmbeddingModel extends MockEmbeddingModelV4 {
  constructor(modelId = 'fake-embed-384', dimensions = 384) {
    super({
      provider: 'fake',
      modelId,
      maxEmbeddingsPerCall: 256,
      supportsParallelCalls: true,
      doEmbed: async ({ values }) => {
        const embeddings = values.map((v) => computeDeterministicEmbedding(v, dimensions));
        const totalTokens = values.reduce((acc, v) => acc + Math.max(1, Math.ceil(v.length / 4)), 0);
        return {
          embeddings,
          usage: { tokens: totalTokens },
          warnings: [],
        };
      },
    });
  }
}

export interface FakeOverrideContext {
  promptText: string;
  options: LanguageModelV4CallOptions;
}

export type FakeOverrideHook = (ctx: FakeOverrideContext) => string | null | undefined;

let activeFakeOverrideHook: FakeOverrideHook | null = null;

export function setFakeOverrideHook(hook: FakeOverrideHook | null): void {
  activeFakeOverrideHook = hook;
}

function extractPromptText(options: LanguageModelV4CallOptions): string {
  const parts: string[] = [];
  for (const msg of options.prompt) {
    if (typeof msg.content === 'string') {
      parts.push(msg.content);
    } else if (Array.isArray(msg.content)) {
      for (const p of msg.content) {
        if (p.type === 'text') {
          parts.push(p.text);
        } else if (p.type === 'file') {
          parts.push(`[Attached file: ${p.mediaType}]`);
        }
      }
    }
  }
  return parts.join('\n');
}

function extractKeywords(text: string): string[] {
  const stop = new Set([
    'what', 'when', 'where', 'which', 'who', 'whom', 'whose', 'why', 'how',
    'the', 'and', 'for', 'are', 'with', 'that', 'this', 'from', 'have', 'does',
    'about', 'into', 'your', 'can', 'you', 'please', 'tell', 'explain', 'find',
  ]);
  return Array.from(
    new Set(
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !stop.has(w)),
    ),
  );
}

function parseSourceBlocks(promptText: string): Array<{
  docId: number;
  title: string;
  startLine: number;
  endLine: number;
  chunkId?: number;
  content: string;
}> {
  const blocks: Array<{
    docId: number;
    title: string;
    startLine: number;
    endLine: number;
    chunkId?: number;
    content: string;
  }> = [];

  const regex =
    /\[Source:\s*doc_id=(\d+)(?:\s*\|\s*chunk_id=(\d+))?\s*\|\s*Title:\s*([^|\]]+?)\s*(?:\|\s*Category:[^|\]]*?)?\s*\|\s*Lines:\s*(\d+)-(\d+)\]\n([\s\S]*?)(?=\n\[Source:|\n---END_SOURCES---|$)/g;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(promptText)) !== null) {
    blocks.push({
      docId: Number(match[1]),
      chunkId: match[2] ? Number(match[2]) : undefined,
      title: match[3].trim(),
      startLine: Number(match[4]),
      endLine: Number(match[5]),
      content: match[6].trim(),
    });
  }
  return blocks;
}

function buildFakeStructuredJson(promptText: string): string {
  // 1. Query Rewriter detection
  if (promptText.includes('TASK:REWRITE_QUERY')) {
    const qMatch = promptText.match(/USER_QUESTION:\s*(.+)/);
    const hintMatch = promptText.match(/REFINED_HINT:\s*(.+)/);
    const question = (qMatch?.[1] ?? 'knowledge base query').trim();
    const hint = hintMatch?.[1]?.trim();
    const keywords = extractKeywords(hint ? `${question} ${hint}` : question);

    const subQueries = [question];
    if (keywords.length > 0) {
      subQueries.push(keywords.slice(0, 5).join(' '));
    }
    if (hint && hint !== 'none') {
      subQueries.push(hint);
    } else if (keywords.length >= 2) {
      subQueries.push(`${keywords[0]} ${keywords[keywords.length - 1]} details`);
    }

    return JSON.stringify({
      reasoning: `Generated semantic and keyword sub-queries from "${question}" using deterministic fake rewriter.`,
      subQueries: Array.from(new Set(subQueries)).slice(0, 3),
    });
  }

  // 2. Result Grader detection
  if (promptText.includes('TASK:GRADE_RESULTS')) {
    const qMatch = promptText.match(/USER_QUESTION:\s*(.+)/);
    const question = (qMatch?.[1] ?? '').trim();
    const qKeywords = extractKeywords(question);
    const sources = parseSourceBlocks(promptText);

    if (sources.length === 0) {
      return JSON.stringify({
        isSufficient: false,
        confidence: 0.1,
        relevantChunkIds: [],
        missingInformation: 'No chunks were retrieved from the knowledge base.',
        refinedSearchHint: qKeywords.join(' ') || question,
      });
    }

    const relevantChunkIds: number[] = [];
    let bestHits = 0;

    for (const s of sources) {
      const lower = `${s.title} ${s.content}`.toLowerCase();
      const hits = qKeywords.filter((kw) => lower.includes(kw)).length;
      if (hits > 0 || qKeywords.length === 0) {
        if (s.chunkId !== undefined) relevantChunkIds.push(s.chunkId);
      }
      if (hits > bestHits) bestHits = hits;
    }

    const sufficient = relevantChunkIds.length > 0 && (qKeywords.length === 0 || bestHits >= 1);
    return JSON.stringify({
      isSufficient: sufficient,
      confidence: sufficient ? Math.min(0.95, 0.65 + bestHits * 0.1) : 0.25,
      relevantChunkIds:
        relevantChunkIds.length > 0
          ? relevantChunkIds
          : sources.map((s) => s.chunkId).filter((id): id is number => id !== undefined),
      missingInformation: sufficient ? null : `Could not find direct matches for: ${qKeywords.join(', ')}`,
      refinedSearchHint: sufficient ? null : qKeywords.slice(0, 4).join(' '),
    });
  }

  // 3. Auto-Classifier detection
  if (promptText.includes('TASK:CLASSIFY_DOCUMENT')) {
    const catSection = promptText.match(/AVAILABLE_CATEGORIES:\n([\s\S]*?)\nAVAILABLE_TAGS:/)?.[1] ?? '';
    const docSection = promptText.match(/DOCUMENT_SAMPLE:\n([\s\S]*)$/)?.[1] ?? '';
    const docLower = docSection.toLowerCase();

    const catLines = catSection
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    let bestCatId: number | null = null;
    let bestScore = 0;
    let bestCatPath = '';

    for (const line of catLines) {
      const m = line.match(/^- id=(\d+)\s*\|\s*path=(.+)$/);
      if (!m) continue;
      const id = Number(m[1]);
      const catPath = m[2].trim();
      const words = extractKeywords(catPath.replace(/>/g, ' '));
      const score = words.reduce((acc, w) => acc + (docLower.includes(w) ? 1 : 0), 0);
      if (score > bestScore) {
        bestScore = score;
        bestCatId = id;
        bestCatPath = catPath;
      }
    }

    const docKeywords = extractKeywords(docSection).slice(0, 4);

    return JSON.stringify({
      selectedCategoryId: bestCatId,
      proposedNewCategory:
        bestCatId === null && docKeywords.length > 0
          ? { name: docKeywords[0].charAt(0).toUpperCase() + docKeywords[0].slice(1), parentId: null }
          : null,
      existingTagNames: [],
      newTagNames: docKeywords.slice(0, 3),
      rationale: bestCatId
        ? `Matched existing category "${bestCatPath}" based on document terminology.`
        : `No existing category matched closely; proposed top-level category and extracted key topic tags.`,
    });
  }

  return JSON.stringify({ ok: true });
}

function buildFakeAnswerText(promptText: string): string {
  if (promptText.includes('TASK:VISION_TRANSCRIBE')) {
    return '# Transcribed Document Page\n\n> Transcribed by Fake Vision Provider for local testing.\n\nContent extracted cleanly.';
  }

  const qMatch = promptText.match(/USER_QUESTION:\s*(.+)/);
  const question = (qMatch?.[1] ?? 'your question').trim();
  const sources = parseSourceBlocks(promptText);

  if (sources.length === 0) {
    return `I could not find supporting evidence in the current knowledge base for "${question}". Try uploading relevant documents or broadening your category and tag filters.`;
  }

  const qKeywords = extractKeywords(question);
  const ranked = [...sources].sort((a, b) => {
    const scoreA = qKeywords.filter((k) => `${a.title} ${a.content}`.toLowerCase().includes(k)).length;
    const scoreB = qKeywords.filter((k) => `${b.title} ${b.content}`.toLowerCase().includes(k)).length;
    return scoreB - scoreA;
  });

  const topSources = ranked.slice(0, 3);
  const bullets = topSources.map((src) => {
    const cleanLines = src.content
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    const excerpt = (cleanLines[0] ?? src.content.slice(0, 140)).slice(0, 180);
    return `- **${src.title}**: ${excerpt} [${src.title}:${src.startLine}-${src.endLine}]`;
  });

  return [
    `Based on the retrieved knowledge base sources for **"${question}"**:`,
    '',
    ...bullets,
    '',
    `Summary: The indexed records above directly address the relevant details [${topSources[0].title}:${topSources[0].startLine}-${topSources[0].endLine}].`,
  ].join('\n');
}

const ZERO_USAGE = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 20, text: 20, reasoning: 0 },
};

export class FakeLanguageModel extends MockLanguageModelV4 {
  constructor(modelId = 'fake-rag-agent-v1') {
    super({
      provider: 'fake',
      modelId,
      doGenerate: async (options) => {
        const promptText = extractPromptText(options);
        const override = activeFakeOverrideHook?.({ promptText, options });
        const wantsJson =
          options.responseFormat?.type === 'json' ||
          promptText.includes('TASK:REWRITE_QUERY') ||
          promptText.includes('TASK:GRADE_RESULTS') ||
          promptText.includes('TASK:CLASSIFY_DOCUMENT');

        const text =
          override !== null && override !== undefined
            ? override
            : wantsJson
              ? buildFakeStructuredJson(promptText)
              : buildFakeAnswerText(promptText);

        return {
          content: [{ type: 'text', text }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: ZERO_USAGE,
          warnings: [],
        };
      },
      doStream: async (options) => {
        const promptText = extractPromptText(options);
        const override = activeFakeOverrideHook?.({ promptText, options });
        const isReasoner = /reason|think/i.test(modelId) && options.reasoning !== 'none';

        const hasToolResultsInPrompt = options.prompt.some((m) => m.role === 'tool');
        const sources = parseSourceBlocks(promptText);
        const hasReadLinesTool = Boolean(
          options.tools?.some((t) => t.name === 'read_document_lines'),
        );

        // When acting as a reasoner with tools attached on first synthesis step, emit reasoning + a real tool call
        if (
          override === undefined &&
          isReasoner &&
          hasReadLinesTool &&
          !hasToolResultsInPrompt &&
          sources.length > 0
        ) {
          const topSrc = sources[0];
          const reasonId = 'fake-reason-0';
          const reasoningText = [
            `Evaluating ${sources.length} retrieved source chunk(s) for the question.`,
            `Top candidate is "${topSrc.title}" (lines ${topSrc.startLine}-${topSrc.endLine}).`,
            `Calling read_document_lines to verify exact surrounding lines before synthesizing the cited response.`,
          ].join(' ');
          const reasonTokens = reasoningText.split(/(\s+)/).filter(Boolean);

          const stream = new ReadableStream<LanguageModelV4StreamPart>({
            start(controller) {
              controller.enqueue({ type: 'stream-start', warnings: [] });
              controller.enqueue({ type: 'reasoning-start', id: reasonId });
              for (const tok of reasonTokens) {
                controller.enqueue({ type: 'reasoning-delta', id: reasonId, delta: tok });
              }
              controller.enqueue({ type: 'reasoning-end', id: reasonId });
              controller.enqueue({
                type: 'tool-call',
                toolCallId: 'fake-call-read-lines-1',
                toolName: 'read_document_lines',
                input: JSON.stringify({
                  documentId: topSrc.docId,
                  startLine: Math.max(1, topSrc.startLine),
                  endLine: topSrc.endLine + 2,
                }),
              });
              controller.enqueue({
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                usage: ZERO_USAGE,
              });
              controller.close();
            },
          });

          return { stream };
        }

        const fullText =
          override !== null && override !== undefined ? override : buildFakeAnswerText(promptText);

        const tokens = fullText.split(/(\s+)/).filter(Boolean);
        const id = 'fake-text-0';
        const reasonId = 'fake-reason-1';
        const postToolReasoning = isReasoner
          ? hasToolResultsInPrompt
            ? 'Verified the exact source lines returned by read_document_lines. Ready to write a grounded, line-cited answer.'
            : 'Reviewed retrieved sources and confirmed exact line ranges for citation.'
          : '';
        const reasonTokens = postToolReasoning
          ? postToolReasoning.split(/(\s+)/).filter(Boolean)
          : [];

        const stream = new ReadableStream<LanguageModelV4StreamPart>({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            if (reasonTokens.length > 0) {
              controller.enqueue({ type: 'reasoning-start', id: reasonId });
              for (const tok of reasonTokens) {
                controller.enqueue({ type: 'reasoning-delta', id: reasonId, delta: tok });
              }
              controller.enqueue({ type: 'reasoning-end', id: reasonId });
            }
            controller.enqueue({ type: 'text-start', id });
            for (const tok of tokens) {
              controller.enqueue({ type: 'text-delta', id, delta: tok });
            }
            controller.enqueue({ type: 'text-end', id });
            controller.enqueue({
              type: 'finish',
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: ZERO_USAGE,
            });
            controller.close();
          },
        });

        return { stream };
      },
    });
  }
}
