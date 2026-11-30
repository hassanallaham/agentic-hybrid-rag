import type { DB } from '../knex.ts';
import { decryptSecret, encryptSecret, maskSecret } from '../../utils/crypto.ts';

export type LLMProviderId =
  | 'fake'
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'openai-compatible'
  | 'anthropic-compatible'
  | 'ollama'
  | 'lm-studio'
  | 'llama-cpp';

export type RerankerProviderId = 'none' | 'local-bm25' | 'cohere' | 'jina' | 'fake';

export interface ProviderEndpointConfig {
  provider: LLMProviderId;
  model: string;
  baseUrl?: string;
  apiKey?: string;
  temperature?: number;
  disableReasoning?: boolean;
}

export interface AppSettings {
  llm: ProviderEndpointConfig;
  utilityLlm: ProviderEndpointConfig & { enabled: boolean };
  visionLlm: ProviderEndpointConfig & { enabled: boolean };
  embedding: {
    provider: LLMProviderId;
    model: string;
    baseUrl?: string;
    apiKey?: string;
    dimensions?: number;
    maxTokens?: number;
  };
  reranker: {
    enabled: boolean;
    provider: RerankerProviderId;
    model?: string;
    apiKey?: string;
    baseUrl?: string;
  };
  agent: {
    maxIterations: number;
    topK: number;
    candidatePool: number;
    autoClassifyOnIngest: boolean;
    autoApplyClassification: boolean;
  };
  ingestion: {
    pdfTier: 'auto' | 'text' | 'vision' | 'ocr';
    chunkOverlapPct: number;
  };
}

export const DEFAULT_SETTINGS: AppSettings = {
  llm: {
    provider: 'fake',
    model: 'fake-rag-agent-v1',
    baseUrl: '',
    apiKey: '',
    temperature: 0.2,
    disableReasoning: false,
  },
  utilityLlm: {
    enabled: false,
    provider: 'fake',
    model: 'fake-rag-utility-v1',
    baseUrl: '',
    apiKey: '',
    disableReasoning: false,
  },
  visionLlm: {
    enabled: false,
    provider: 'fake',
    model: 'fake-vision-v1',
    baseUrl: '',
    apiKey: '',
  },
  embedding: {
    provider: 'fake',
    model: 'fake-embed-384',
    baseUrl: '',
    apiKey: '',
    dimensions: 384,
    maxTokens: 512,
  },
  reranker: {
    enabled: true,
    provider: 'local-bm25',
    model: 'local-lexical-cross-scorer',
    apiKey: '',
    baseUrl: '',
  },
  agent: {
    maxIterations: 3,
    topK: 8,
    candidatePool: 40,
    autoClassifyOnIngest: false,
    autoApplyClassification: false,
  },
  ingestion: {
    pdfTier: 'auto',
    chunkOverlapPct: 12,
  },
};

const SETTINGS_KEY = 'app_settings';

function mergeDeep(base: AppSettings, override: Partial<AppSettings>): AppSettings {
  const mergedEmbedding = { ...base.embedding, ...(override.embedding ?? {}) };
  if (override.embedding && !('dimensions' in override.embedding)) {
    mergedEmbedding.dimensions = undefined;
  }
  return {
    llm: { ...base.llm, ...(override.llm ?? {}) },
    utilityLlm: { ...base.utilityLlm, ...(override.utilityLlm ?? {}) },
    visionLlm: { ...base.visionLlm, ...(override.visionLlm ?? {}) },
    embedding: mergedEmbedding,
    reranker: { ...base.reranker, ...(override.reranker ?? {}) },
    agent: { ...base.agent, ...(override.agent ?? {}) },
    ingestion: { ...base.ingestion, ...(override.ingestion ?? {}) },
  };
}

export async function getSettings(db: DB): Promise<AppSettings> {
  const row = await db('settings').where({ key: SETTINGS_KEY }).first();
  if (!row) return structuredClone(DEFAULT_SETTINGS);

  const parsed = JSON.parse(row.value_json) as Partial<AppSettings>;
  const merged = mergeDeep(DEFAULT_SETTINGS, parsed);

  merged.llm.apiKey = decryptSecret(merged.llm.apiKey ?? '');
  merged.utilityLlm.apiKey = decryptSecret(merged.utilityLlm.apiKey ?? '');
  merged.visionLlm.apiKey = decryptSecret(merged.visionLlm.apiKey ?? '');
  merged.embedding.apiKey = decryptSecret(merged.embedding.apiKey ?? '');
  merged.reranker.apiKey = decryptSecret(merged.reranker.apiKey ?? '');

  return merged;
}

export async function getPublicSettings(db: DB): Promise<AppSettings> {
  const raw = await getSettings(db);
  return {
    ...raw,
    llm: { ...raw.llm, apiKey: maskSecret(raw.llm.apiKey) },
    utilityLlm: { ...raw.utilityLlm, apiKey: maskSecret(raw.utilityLlm.apiKey) },
    visionLlm: { ...raw.visionLlm, apiKey: maskSecret(raw.visionLlm.apiKey) },
    embedding: { ...raw.embedding, apiKey: maskSecret(raw.embedding.apiKey) },
    reranker: { ...raw.reranker, apiKey: maskSecret(raw.reranker.apiKey) },
  };
}

function preserveOrEncrypt(incoming: string | undefined, existingPlain: string | undefined): string {
  if (incoming === undefined) return encryptSecret(existingPlain ?? '');
  if (incoming.includes('••••')) return encryptSecret(existingPlain ?? '');
  return encryptSecret(incoming.trim());
}

export async function updateSettings(
  db: DB,
  patch: Partial<AppSettings>,
): Promise<AppSettings> {
  const current = await getSettings(db);
  const next = mergeDeep(current, patch);

  // Clamp guardrails
  next.agent.maxIterations = Math.min(5, Math.max(1, Number(next.agent.maxIterations) || 3));
  next.agent.topK = Math.min(30, Math.max(1, Number(next.agent.topK) || 8));
  next.agent.candidatePool = Math.min(100, Math.max(10, Number(next.agent.candidatePool) || 40));
  next.ingestion.chunkOverlapPct = Math.min(
    30,
    Math.max(0, Number(next.ingestion.chunkOverlapPct) || 12),
  );

  const rawDims = next.embedding.dimensions;
  if (rawDims === undefined || rawDims === null || Number(rawDims) <= 0 || Number.isNaN(Number(rawDims))) {
    next.embedding.dimensions = undefined;
  } else {
    next.embedding.dimensions = Math.min(8192, Math.max(16, Math.floor(Number(rawDims))));
  }

  const toStore: AppSettings = {
    ...next,
    llm: { ...next.llm, apiKey: preserveOrEncrypt(patch.llm?.apiKey, current.llm.apiKey) },
    utilityLlm: {
      ...next.utilityLlm,
      apiKey: preserveOrEncrypt(patch.utilityLlm?.apiKey, current.utilityLlm.apiKey),
    },
    visionLlm: {
      ...next.visionLlm,
      apiKey: preserveOrEncrypt(patch.visionLlm?.apiKey, current.visionLlm.apiKey),
    },
    embedding: {
      ...next.embedding,
      apiKey: preserveOrEncrypt(patch.embedding?.apiKey, current.embedding.apiKey),
    },
    reranker: {
      ...next.reranker,
      apiKey: preserveOrEncrypt(patch.reranker?.apiKey, current.reranker.apiKey),
    },
  };

  await db('settings')
    .insert({
      key: SETTINGS_KEY,
      value_json: JSON.stringify(toStore),
      updated_at: db.fn.now(),
    })
    .onConflict('key')
    .merge({
      value_json: JSON.stringify(toStore),
      updated_at: db.fn.now(),
    });

  return getPublicSettings(db);
}
