import { generateText, Output, type LanguageModel } from 'ai';
import type { z } from 'zod';

export function formatProviderError(err: unknown): string {
  if (!err) return 'Unknown provider error';
  if (typeof err === 'string') return err;

  const anyErr = err as Record<string, any>;
  const parts: string[] = [];

  if (typeof anyErr.statusCode === 'number') {
    parts.push(`HTTP ${anyErr.statusCode}`);
  }

  const dataMsg =
    anyErr.data?.error?.message ||
    anyErr.data?.message ||
    (typeof anyErr.data === 'string' ? anyErr.data : '');

  let bodyMsg = '';
  if (typeof anyErr.responseBody === 'string' && anyErr.responseBody.trim()) {
    try {
      const parsed = JSON.parse(anyErr.responseBody);
      bodyMsg = parsed?.error?.message || parsed?.message || anyErr.responseBody;
    } catch {
      bodyMsg = anyErr.responseBody;
    }
  }

  const baseMsg = anyErr.message || String(err);
  const detail = dataMsg || bodyMsg;

  if (detail && !baseMsg.includes(detail)) {
    parts.push(`${baseMsg}: ${String(detail).slice(0, 300)}`);
  } else {
    parts.push(baseMsg);
  }

  if (anyErr.cause?.message && !parts.join(' ').includes(anyErr.cause.message)) {
    parts.push(`(${anyErr.cause.message})`);
  }

  return parts.join(' — ');
}

export function stripThinkBlocks(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\/?think>/gi, '')
    .trim();
}

export function extractJsonObject(raw: string): unknown {
  const withoutThink = stripThinkBlocks(raw);
  const trimmed = withoutThink
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(trimmed);
  } catch {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    }
    throw new SyntaxError(`Model did not return valid JSON: ${trimmed.slice(0, 200)}`);
  }
}

export async function generateStructuredObject<T extends z.ZodTypeAny>(opts: {
  model: LanguageModel;
  schema: T;
  schemaHint: string;
  prompt: string;
  disableReasoning?: boolean;
  abortSignal?: AbortSignal;
}): Promise<z.infer<T>> {
  const reasoningOpts = opts.disableReasoning ? { reasoning: 'none' as const } : {};
  const noThinkSuffix = opts.disableReasoning ? ' /no_think' : '';

  try {
    const res = await generateText({
      model: opts.model,
      output: Output.object({ schema: opts.schema }),
      ...(opts.disableReasoning
        ? {
            system:
              'Output structured JSON directly without chain-of-thought reasoning or <think> tags. /no_think',
          }
        : {}),
      prompt: opts.prompt,
      ...reasoningOpts,
      abortSignal: opts.abortSignal,
    });
    return res.output as z.infer<T>;
  } catch (err: any) {
    if (opts.abortSignal?.aborted || err?.name === 'AbortError') {
      throw err;
    }

    // Fallback for providers/local servers (e.g. llama.cpp, Ollama, LM Studio, strict proxies)
    // that reject JSON Schema `response_format` with 400 Bad Request.
    console.warn(
      '[Structured Output Fallback] Retrying with plain JSON text mode after error:',
      formatProviderError(err),
    );

    const fallbackRes = await generateText({
      model: opts.model,
      system: [
        'Respond ONLY with a single valid JSON object matching the exact schema below.',
        'Do not include markdown code fences, <think> tags, explanations, or extra text.',
        `JSON Schema Hint: ${opts.schemaHint}${noThinkSuffix}`,
      ].join('\n'),
      prompt: opts.prompt,
      ...reasoningOpts,
      abortSignal: opts.abortSignal,
    });

    const parsed = extractJsonObject(fallbackRes.text);
    return opts.schema.parse(parsed) as z.infer<T>;
  }
}
