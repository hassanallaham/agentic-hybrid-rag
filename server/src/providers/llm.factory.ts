import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText, type LanguageModel } from 'ai';
import type { AppSettings, ProviderEndpointConfig } from '../db/repositories/settingsRepo.ts';
import { FakeLanguageModel } from './fake.provider.ts';
import { stripThinkBlocks } from './structured.ts';

function resolveApiKey(cfg: ProviderEndpointConfig): string {
  if (cfg.apiKey && cfg.apiKey.trim()) return cfg.apiKey.trim();
  switch (cfg.provider) {
    case 'openai':
      return process.env.OPENAI_API_KEY ?? '';
    case 'anthropic':
      return process.env.ANTHROPIC_API_KEY ?? '';
    case 'google':
      return process.env.GEMINI_API_KEY ?? '';
    default:
      return 'local-no-key-required';
  }
}

function normalizeV1BaseUrl(rawUrl: string | undefined, fallback: string): string {
  const base = (rawUrl && rawUrl.trim() ? rawUrl.trim() : fallback).replace(/\/+$/, '');
  try {
    const parsed = new URL(base);
    if (parsed.pathname === '' || parsed.pathname === '/') {
      return `${base}/v1`;
    }
    return base;
  } catch {
    return base.endsWith('/v1') ? base : `${base}/v1`;
  }
}

export function createLanguageModel(cfg: ProviderEndpointConfig): LanguageModel {
  const apiKey = resolveApiKey(cfg);

  switch (cfg.provider) {
    case 'fake':
      return new FakeLanguageModel(cfg.model || 'fake-rag-agent-v1');

    case 'openai': {
      const hasCustomBase = Boolean(cfg.baseUrl?.trim());
      const openai = createOpenAI({
        apiKey,
        ...(hasCustomBase ? { baseURL: cfg.baseUrl!.trim().replace(/\/+$/, '') } : {}),
      });
      const modelId = cfg.model || 'gpt-4o-mini';
      return hasCustomBase ? openai.chat(modelId) : openai(modelId);
    }

    case 'anthropic': {
      const anthropic = createAnthropic({
        apiKey,
      });
      return anthropic(cfg.model || 'claude-3-5-sonnet-latest');
    }

    case 'anthropic-compatible': {
      const anthropic = createAnthropic({
        apiKey: apiKey || 'compatible-key',
        baseURL: (cfg.baseUrl?.trim() || 'http://localhost:8080/v1').replace(/\/+$/, ''),
      });
      return anthropic(cfg.model || 'claude-3-5-sonnet-latest');
    }

    case 'google': {
      const google = createGoogleGenerativeAI({
        apiKey,
      });
      return google(cfg.model || 'gemini-4-hydrogen');
    }

    case 'openai-compatible': {
      const compat = createOpenAICompatible({
        name: 'openai-compatible',
        baseURL: normalizeV1BaseUrl(cfg.baseUrl, 'http://localhost:8000/v1'),
        apiKey: apiKey || 'compatible-key',
        supportsStructuredOutputs: true,
      });
      return compat.chatModel(cfg.model || 'default');
    }

    case 'ollama': {
      const ollama = createOpenAICompatible({
        name: 'ollama',
        baseURL: normalizeV1BaseUrl(cfg.baseUrl, 'http://localhost:11434/v1'),
        apiKey: apiKey || 'ollama',
        supportsStructuredOutputs: true,
      });
      return ollama.chatModel(cfg.model || 'llama3.2');
    }

    case 'lm-studio': {
      const lmStudio = createOpenAICompatible({
        name: 'lm-studio',
        baseURL: normalizeV1BaseUrl(cfg.baseUrl, 'http://localhost:1234/v1'),
        apiKey: apiKey || 'lm-studio',
        supportsStructuredOutputs: true,
      });
      return lmStudio.chatModel(cfg.model || 'local-model');
    }

    case 'llama-cpp': {
      const llamaCpp = createOpenAICompatible({
        name: 'llama-cpp',
        baseURL: normalizeV1BaseUrl(cfg.baseUrl, 'http://localhost:8080/v1'),
        apiKey: apiKey || 'llama-cpp',
        supportsStructuredOutputs: true,
      });
      return llamaCpp.chatModel(cfg.model || 'local-gguf');
    }

    default:
      throw new Error(`Unsupported LLM provider: ${String(cfg.provider)}`);
  }
}

export function getEffectiveUtilityConfig(settings: AppSettings): ProviderEndpointConfig {
  return settings.utilityLlm.enabled ? settings.utilityLlm : settings.llm;
}

export function getPrimaryLlm(settings: AppSettings): LanguageModel {
  return createLanguageModel(settings.llm);
}

export function getUtilityLlm(settings: AppSettings): LanguageModel {
  return createLanguageModel(getEffectiveUtilityConfig(settings));
}

export function getVisionLlm(settings: AppSettings): LanguageModel | null {
  if (settings.visionLlm.enabled) {
    return createLanguageModel(settings.visionLlm);
  }
  if (settings.llm.provider === 'fake') {
    return createLanguageModel(settings.llm);
  }
  return null;
}

export async function transcribeImageWithVision(
  settings: AppSettings,
  imageBuffer: Buffer,
  mimeType: string,
  instruction = 'Transcribe all visible text, tables, headings, and describe charts or diagrams in clean Markdown.',
): Promise<string> {
  const visionModel = getVisionLlm(settings);
  if (!visionModel) {
    throw new Error('No Vision LLM configured.');
  }

  const result = await generateText({
    model: visionModel,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: `TASK:VISION_TRANSCRIBE\n${instruction}` },
          {
            type: 'image',
            image: imageBuffer,
            mediaType: mimeType,
          },
        ],
      },
    ],
  });

  return result.text;
}

export async function testLlmConnection(cfg: ProviderEndpointConfig): Promise<{
  ok: boolean;
  provider: string;
  model: string;
  sample: string;
}> {
  const model = createLanguageModel(cfg);
  const disableReasoning = Boolean(cfg.disableReasoning);
  const res = await generateText({
    model,
    ...(disableReasoning
      ? {
          system: 'Reply directly without reasoning or <think> tags. /no_think',
          reasoning: 'none' as const,
        }
      : {}),
    prompt: 'Reply with OK in one short phrase.',
  });
  const text = disableReasoning ? stripThinkBlocks(res.text) : res.text.trim();
  return {
    ok: true,
    provider: cfg.provider,
    model: cfg.model,
    sample: text.slice(0, 120),
  };
}
