import { createOpenAI } from '@ai-sdk/openai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { embed, embedMany, type EmbeddingModel } from 'ai';
import type { AppSettings, LLMProviderId } from '../db/repositories/settingsRepo.ts';
import { FakeEmbeddingModel } from './fake.provider.ts';

export interface EmbeddingModelSpec {
  defaultDimensions: number;
  maxTokens: number;
}

export const EMBEDDING_MODEL_REGISTRY: Record<string, EmbeddingModelSpec> = {
  'fake-embed-384': { defaultDimensions: 384, maxTokens: 512 },
  'fake-embed-768': { defaultDimensions: 768, maxTokens: 1024 },
  'text-embedding-3-small': { defaultDimensions: 1536, maxTokens: 8191 },
  'text-embedding-3-large': { defaultDimensions: 3072, maxTokens: 8191 },
  'gemini-embedding-2': { defaultDimensions: 768, maxTokens: 2048 },
  'text-embedding-004': { defaultDimensions: 768, maxTokens: 2048 },
  'nomic-embed-text': { defaultDimensions: 768, maxTokens: 8192 },
  'mxbai-embed-large': { defaultDimensions: 1024, maxTokens: 512 },
  'bge-small-en-v1.5': { defaultDimensions: 384, maxTokens: 512 },
  'bge-base-en-v1.5': { defaultDimensions: 768, maxTokens: 512 },
};

function normalizeV1BaseUrl(rawUrl: string | undefined, fallback: string): string {
  const base = (rawUrl && rawUrl.trim() ? rawUrl.trim() : fallback).replace(/\/+$/, '');
  return base.endsWith('/v1') ? base : `${base}/v1`;
}

export interface EmbedderHandle {
  provider: LLMProviderId;
  modelName: string;
  maxTokens: number;
  expectedDimensions?: number;
  embed: (text: string) => Promise<number[]>;
  embedMany: (texts: string[]) => Promise<number[][]>;
}

export function createEmbeddingModel(cfg: AppSettings['embedding']): EmbeddingModel {
  const apiKey =
    cfg.apiKey?.trim() ||
    (cfg.provider === 'openai'
      ? process.env.OPENAI_API_KEY ?? ''
      : cfg.provider === 'google'
        ? process.env.GEMINI_API_KEY ?? ''
        : 'local-no-key');

  switch (cfg.provider) {
    case 'fake': {
      const reg = EMBEDDING_MODEL_REGISTRY[cfg.model];
      const dims = cfg.dimensions ?? reg?.defaultDimensions ?? 384;
      return new FakeEmbeddingModel(cfg.model || 'fake-embed-384', dims);
    }

    case 'openai': {
      const openai = createOpenAI({
        apiKey,
        ...(cfg.baseUrl?.trim() ? { baseURL: cfg.baseUrl.trim() } : {}),
      });
      return openai.embedding(cfg.model || 'text-embedding-3-small');
    }

    case 'google': {
      const google = createGoogleGenerativeAI({ apiKey });
      return google.embeddingModel(cfg.model || 'gemini-embedding-2');
    }

    case 'openai-compatible': {
      const compat = createOpenAICompatible({
        name: 'openai-compatible',
        baseURL: normalizeV1BaseUrl(cfg.baseUrl, 'http://localhost:8000/v1'),
        apiKey,
      });
      return compat.embeddingModel(cfg.model || 'text-embedding-3-small');
    }

    case 'ollama': {
      const ollama = createOpenAICompatible({
        name: 'ollama',
        baseURL: normalizeV1BaseUrl(cfg.baseUrl, 'http://localhost:11434/v1'),
        apiKey: apiKey || 'ollama',
      });
      return ollama.embeddingModel(cfg.model || 'nomic-embed-text');
    }

    case 'lm-studio': {
      const lmStudio = createOpenAICompatible({
        name: 'lm-studio',
        baseURL: normalizeV1BaseUrl(cfg.baseUrl, 'http://localhost:1234/v1'),
        apiKey: apiKey || 'lm-studio',
      });
      return lmStudio.embeddingModel(cfg.model || 'nomic-embed-text');
    }

    case 'llama-cpp': {
      const llamaCpp = createOpenAICompatible({
        name: 'llama-cpp',
        baseURL: normalizeV1BaseUrl(cfg.baseUrl, 'http://localhost:8080/v1'),
        apiKey: apiKey || 'llama-cpp',
      });
      return llamaCpp.embeddingModel(cfg.model || 'nomic-embed-text');
    }

    default:
      throw new Error(`Provider "${cfg.provider}" does not expose an embedding endpoint.`);
  }
}

export function normalizeEmbeddingDimensions(vec: number[], targetDims?: number): number[] {
  if (!targetDims || targetDims <= 0) return vec;
  if (vec.length === targetDims) return vec;
  if (vec.length < targetDims) {
    throw new Error(
      `Embedding model returned ${vec.length} dimensions, which is smaller than configured target (${targetDims}). Clear Vector Dimensions to auto-detect or choose <= ${vec.length}.`,
    );
  }
  // Matryoshka prefix truncation + L2 normalization when endpoint returns larger vectors
  const sliced = vec.slice(0, targetDims);
  let normSq = 0;
  for (let i = 0; i < sliced.length; i++) {
    normSq += sliced[i] * sliced[i];
  }
  const norm = Math.sqrt(normSq);
  if (!norm) return sliced;
  return sliced.map((v) => v / norm);
}

export function createEmbedder(settings: AppSettings): EmbedderHandle {
  const cfg = settings.embedding;
  const reg = EMBEDDING_MODEL_REGISTRY[cfg.model];
  const maxTokens = cfg.maxTokens ?? reg?.maxTokens ?? 512;
  const targetDims =
    cfg.dimensions && Number.isFinite(cfg.dimensions) && cfg.dimensions > 0
      ? Math.floor(cfg.dimensions)
      : undefined;
  const expectedDimensions =
    targetDims ?? (cfg.provider === 'fake' ? (reg?.defaultDimensions ?? 384) : undefined);
  const model = createEmbeddingModel(cfg);

  const runEmbed = async (text: string): Promise<number[]> => {
    if (targetDims) {
      try {
        const res = await embed({ model, value: text, dimensions: targetDims });
        return normalizeEmbeddingDimensions(res.embedding, targetDims);
      } catch (err: any) {
        if (err?.statusCode === 400 || err?.statusCode === 422) {
          const fallback = await embed({ model, value: text });
          return normalizeEmbeddingDimensions(fallback.embedding, targetDims);
        }
        throw err;
      }
    }
    const res = await embed({ model, value: text });
    return res.embedding;
  };

  const runEmbedMany = async (texts: string[]): Promise<number[][]> => {
    if (texts.length === 0) return [];
    const batchSize = 64;
    const all: number[][] = [];
    for (let i = 0; i < texts.length; i += batchSize) {
      const slice = texts.slice(i, i + batchSize);
      let batchEmbeddings: number[][];
      if (targetDims) {
        try {
          const res = await embedMany({ model, values: slice, dimensions: targetDims });
          batchEmbeddings = res.embeddings;
        } catch (err: any) {
          if (err?.statusCode === 400 || err?.statusCode === 422) {
            const fallback = await embedMany({ model, values: slice });
            batchEmbeddings = fallback.embeddings;
          } else {
            throw err;
          }
        }
        all.push(...batchEmbeddings.map((v) => normalizeEmbeddingDimensions(v, targetDims)));
      } else {
        const res = await embedMany({ model, values: slice });
        all.push(...res.embeddings);
      }
    }
    return all;
  };

  return {
    provider: cfg.provider,
    modelName: cfg.model,
    maxTokens,
    expectedDimensions,
    embed: runEmbed,
    embedMany: runEmbedMany,
  };
}
