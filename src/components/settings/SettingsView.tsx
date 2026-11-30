import { useEffect, useState } from 'react';
import { CheckCircle2, Play, RefreshCw, Save, Terminal } from 'lucide-react';
import { api } from '../../api/client';
import type {
  AppSettings,
  EmbeddingModelInfo,
  LLMProviderId,
  ReindexStatus,
  RerankerProviderId,
} from '../../types/api';

const LLM_PROVIDERS: Array<{ id: LLMProviderId; label: string; defaultModel: string; defaultUrl?: string }> = [
  { id: 'fake', label: 'Fake Provider (Built-in Dev/Test)', defaultModel: 'fake-rag-agent-v1' },
  { id: 'openai', label: 'OpenAI', defaultModel: 'gpt-4o-mini' },
  { id: 'anthropic', label: 'Anthropic', defaultModel: 'claude-3-5-sonnet-latest' },
  { id: 'google', label: 'Google Gemini', defaultModel: 'gemini-4-hydrogen' },
  { id: 'openai-compatible', label: 'OpenAI-Compatible', defaultModel: 'default', defaultUrl: 'http://localhost:8000/v1' },
  { id: 'anthropic-compatible', label: 'Anthropic-Compatible', defaultModel: 'claude-3-5-sonnet-latest', defaultUrl: 'http://localhost:8080/v1' },
  { id: 'ollama', label: 'Ollama (Local)', defaultModel: 'llama3.2', defaultUrl: 'http://localhost:11434/v1' },
  { id: 'lm-studio', label: 'LM Studio (Local)', defaultModel: 'local-model', defaultUrl: 'http://localhost:1234/v1' },
  { id: 'llama-cpp', label: 'llama.cpp Server (Local)', defaultModel: 'local-gguf', defaultUrl: 'http://localhost:8080/v1' },
];

const EMBED_PROVIDERS: Array<{ id: LLMProviderId; label: string; defaultModel: string; defaultDims?: number }> = [
  { id: 'fake', label: 'Fake Embeddings (Dev/Test)', defaultModel: 'fake-embed-384', defaultDims: 384 },
  { id: 'openai', label: 'OpenAI Embeddings', defaultModel: 'text-embedding-3-small', defaultDims: 1536 },
  { id: 'google', label: 'Google Gemini Embeddings', defaultModel: 'gemini-embedding-2', defaultDims: 768 },
  { id: 'openai-compatible', label: 'OpenAI-Compatible', defaultModel: 'text-embedding-3-small' },
  { id: 'ollama', label: 'Ollama Embeddings', defaultModel: 'nomic-embed-text', defaultDims: 768 },
  { id: 'lm-studio', label: 'LM Studio Embeddings', defaultModel: 'nomic-embed-text', defaultDims: 768 },
  { id: 'llama-cpp', label: 'llama.cpp Embeddings', defaultModel: 'nomic-embed-text', defaultDims: 768 },
];

export function SettingsView() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [reindexStatus, setReindexStatus] = useState<ReindexStatus | null>(null);
  const [embedModels, setEmbedModels] = useState<EmbeddingModelInfo[]>([]);
  const [tab, setTab] = useState<'providers' | 'embeddings' | 'tools'>('providers');

  const [saving, setSaving] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Agent tool explorer state
  const [toolSchemas, setToolSchemas] = useState<any[]>([]);
  const [selectedTool, setSelectedTool] = useState('search_knowledge_base');
  const [toolArgsJson, setToolArgsJson] = useState('{\n  "query": "hybrid search RRF",\n  "topK": 5\n}');
  const [toolOutput, setToolOutput] = useState<string>('');

  const loadAll = async () => {
    const [s, rStatus, models, schemas] = await Promise.all([
      api.getSettings(),
      api.getEmbeddingStatus(),
      api.listEmbeddingModels(),
      api.getAgentToolsSchema(),
    ]);
    setSettings(s);
    setReindexStatus(rStatus);
    setEmbedModels(models.models);
    setToolSchemas(schemas.tools);
  };

  useEffect(() => {
    loadAll().catch((e) => setErrorBanner(e instanceof Error ? e.message : 'Failed to load settings'));
  }, []);

  if (!settings) {
    return (
      <div className="p-8 text-sm text-slate-500 dark:text-slate-400">Loading settings...</div>
    );
  }

  const handleSave = async () => {
    setSaving(true);
    setErrorBanner(null);
    setStatusBanner(null);
    try {
      const updated = await api.updateSettings(settings);
      setSettings(updated);
      setStatusBanner('Configuration saved.');
      const rStatus = await api.getEmbeddingStatus();
      setReindexStatus(rStatus);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (target: 'llm' | 'utilityLlm' | 'visionLlm' | 'embedding') => {
    setErrorBanner(null);
    setStatusBanner(null);
    try {
      await api.updateSettings(settings);
      const res = await api.testProvider(target);
      setStatusBanner(
        res.dimensions
          ? `Connected ${res.provider}/${res.model} (${res.dimensions}d active vector space)`
          : `Connected ${res.provider}/${res.model}: "${res.sample}"`,
      );
      await loadAll();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Connection test failed');
    }
  };

  const handleReindex = async () => {
    setReindexing(true);
    setErrorBanner(null);
    setStatusBanner(null);
    try {
      const res = await api.triggerReindex();
      setReindexStatus(res);
      setStatusBanner(`Re-indexed ${res.processed} chunks into ${res.activeModel?.table_name ?? 'active vector table'}.`);
      await loadAll();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Re-index failed');
    } finally {
      setReindexing(false);
    }
  };

  const handleRunTool = async () => {
    setErrorBanner(null);
    try {
      const args = JSON.parse(toolArgsJson);
      const res = await api.executeAgentTool(selectedTool, args);
      setToolOutput(JSON.stringify(res.result, null, 2));
    } catch (err) {
      setToolOutput(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-6 dark:bg-slate-950">
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
              Providers, Embeddings & Agent Configuration
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              API keys are stored server-side and masked in browser responses. Fake providers operate locally without external API calls.
            </p>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
          >
            <Save className="h-4 w-4" />
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1 w-fit dark:bg-slate-800">
          {(
            [
              { id: 'providers', label: 'LLM & Vision Providers' },
              { id: 'embeddings', label: 'Embeddings, Reranker & Guardrails' },
              { id: 'tools', label: 'AI Agent Tool API' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                tab === t.id
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {statusBanner && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{statusBanner}</span>
          </div>
        )}

        {errorBanner && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
            {errorBanner}
          </div>
        )}

        {tab === 'providers' && (
          <div className="space-y-6">
            {/* Primary Reasoning LLM */}
            <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Primary Reasoning & Streaming LLM
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Used for final grounded answer generation (and fallback for query rewriting, grading, and auto-tagging).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleTest('llm')}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  Test Connection
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Provider
                  </label>
                  <select
                    value={settings.llm.provider}
                    onChange={(e) => {
                      const pid = e.target.value as LLMProviderId;
                      const preset = LLM_PROVIDERS.find((p) => p.id === pid);
                      setSettings({
                        ...settings,
                        llm: {
                          ...settings.llm,
                          provider: pid,
                          model: preset?.defaultModel ?? settings.llm.model,
                          baseUrl: preset?.defaultUrl ?? '',
                        },
                      });
                    }}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    {LLM_PROVIDERS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Model Name
                  </label>
                  <input
                    type="text"
                    value={settings.llm.model}
                    onChange={(e) =>
                      setSettings({ ...settings, llm: { ...settings.llm, model: e.target.value } })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                  {settings.llm.provider === 'fake' && (
                    <div className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                      <span>Presets:</span>
                      <button
                        type="button"
                        onClick={() =>
                          setSettings({
                            ...settings,
                            llm: { ...settings.llm, model: 'fake-rag-agent-v1' },
                          })
                        }
                        className="underline hover:text-slate-900 dark:hover:text-slate-200"
                      >
                        fake-rag-agent-v1
                      </button>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() =>
                          setSettings({
                            ...settings,
                            llm: { ...settings.llm, model: 'fake-rag-reasoner-v1' },
                          })
                        }
                        className="underline hover:text-slate-900 dark:hover:text-slate-200"
                      >
                        fake-rag-reasoner-v1 (reasoning + tool stream)
                      </button>
                    </div>
                  )}
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Base URL (for Ollama / LM Studio / llama.cpp / Compatible)
                  </label>
                  <input
                    type="text"
                    value={settings.llm.baseUrl ?? ''}
                    onChange={(e) =>
                      setSettings({ ...settings, llm: { ...settings.llm, baseUrl: e.target.value } })
                    }
                    placeholder="e.g., http://localhost:11434/v1"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                    API Key (optional for local / env-configured providers)
                  </label>
                  <input
                    type="password"
                    value={settings.llm.apiKey ?? ''}
                    onChange={(e) =>
                      setSettings({ ...settings, llm: { ...settings.llm, apiKey: e.target.value } })
                    }
                    placeholder="Stored encrypted on server"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              </div>

              <div className="mt-4 border-t border-slate-100 pt-4 dark:border-slate-800">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.llm.disableReasoning)}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        llm: { ...settings.llm, disableReasoning: e.target.checked },
                      })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <span>
                    Disable model reasoning / thinking (sends <code className="font-mono">reasoning: none</code> + <code className="font-mono">/no_think</code> for LM Studio, Ollama, Gemini &amp; OpenAI)
                  </span>
                </label>
              </div>
            </section>

            {/* Optional Utility LLM & Vision LLM */}
            <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between">
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={settings.utilityLlm.enabled}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        utilityLlm: { ...settings.utilityLlm, enabled: e.target.checked },
                      })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Separate Fast Utility LLM (Query Rewrite, Grader, Auto-Tagging)
                  </span>
                </label>
                {settings.utilityLlm.enabled && (
                  <button
                    type="button"
                    onClick={() => handleTest('utilityLlm')}
                    className="rounded-lg border border-slate-200 px-3 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
                  >
                    Test Utility LLM
                  </button>
                )}
              </div>

              {settings.utilityLlm.enabled && (
                <div className="mt-4 space-y-3">
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                    <select
                      value={settings.utilityLlm.provider}
                      onChange={(e) => {
                        const pid = e.target.value as LLMProviderId;
                        const preset = LLM_PROVIDERS.find((p) => p.id === pid);
                        setSettings({
                          ...settings,
                          utilityLlm: {
                            ...settings.utilityLlm,
                            provider: pid,
                            model: preset?.defaultModel ?? settings.utilityLlm.model,
                            baseUrl: preset?.defaultUrl ?? '',
                          },
                        });
                      }}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    >
                      {LLM_PROVIDERS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={settings.utilityLlm.model}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          utilityLlm: { ...settings.utilityLlm, model: e.target.value },
                        })
                      }
                      placeholder="Model"
                      className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                    <input
                      type="text"
                      value={settings.utilityLlm.baseUrl ?? ''}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          utilityLlm: { ...settings.utilityLlm, baseUrl: e.target.value },
                        })
                      }
                      placeholder="Base URL (optional)"
                      className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={Boolean(settings.utilityLlm.disableReasoning)}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          utilityLlm: { ...settings.utilityLlm, disableReasoning: e.target.checked },
                        })
                      }
                      className="h-4 w-4 rounded border-slate-300 text-blue-600"
                    />
                    <span>
                      Disable reasoning on Utility LLM (faster JSON query rewrite, grading &amp; auto-tagging)
                    </span>
                  </label>
                </div>
              )}

              <div className="mt-6 flex items-center justify-between border-t border-slate-100 pt-5 dark:border-slate-800">
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={settings.visionLlm.enabled}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        visionLlm: { ...settings.visionLlm, enabled: e.target.checked },
                      })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Multimodal Vision LLM (Images & Complex Scanned PDFs)
                  </span>
                </label>
                {settings.visionLlm.enabled && (
                  <button
                    type="button"
                    onClick={() => handleTest('visionLlm')}
                    className="rounded-lg border border-slate-200 px-3 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
                  >
                    Test Vision LLM
                  </button>
                )}
              </div>

              {settings.visionLlm.enabled && (
                <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
                  <select
                    value={settings.visionLlm.provider}
                    onChange={(e) => {
                      const pid = e.target.value as LLMProviderId;
                      const preset = LLM_PROVIDERS.find((p) => p.id === pid);
                      setSettings({
                        ...settings,
                        visionLlm: {
                          ...settings.visionLlm,
                          provider: pid,
                          model: preset?.defaultModel ?? settings.visionLlm.model,
                          baseUrl: preset?.defaultUrl ?? '',
                        },
                      });
                    }}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    {LLM_PROVIDERS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={settings.visionLlm.model}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        visionLlm: { ...settings.visionLlm, model: e.target.value },
                      })
                    }
                    placeholder="Vision model (e.g., gemini-4-hydrogen / qwen2.5-vl)"
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                  <input
                    type="text"
                    value={settings.visionLlm.baseUrl ?? ''}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        visionLlm: { ...settings.visionLlm, baseUrl: e.target.value },
                      })
                    }
                    placeholder="Base URL (optional)"
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              )}
            </section>
          </div>
        )}

        {tab === 'embeddings' && (
          <div className="space-y-6">
            <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Dynamic Embedding Space & Vector Re-Indexing
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Each embedding model gets its own dimension-locked sqlite-vec virtual table without re-parsing files.
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleTest('embedding')}
                    className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
                  >
                    Activate & Probe Model
                  </button>
                  <button
                    type="button"
                    disabled={reindexing}
                    onClick={handleReindex}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-blue-600"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${reindexing ? 'animate-spin' : ''}`} />
                    {reindexing ? 'Re-Indexing...' : 'Re-Index Pending Chunks'}
                  </button>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Embedding Provider
                  </label>
                  <select
                    value={settings.embedding.provider}
                    onChange={(e) => {
                      const pid = e.target.value as LLMProviderId;
                      const preset = EMBED_PROVIDERS.find((p) => p.id === pid);
                      const llmPreset = LLM_PROVIDERS.find((p) => p.id === pid);
                      setSettings({
                        ...settings,
                        embedding: {
                          ...settings.embedding,
                          provider: pid,
                          model: preset?.defaultModel ?? settings.embedding.model,
                          baseUrl: llmPreset?.defaultUrl ?? '',
                          dimensions: preset?.defaultDims,
                        },
                      });
                    }}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    {EMBED_PROVIDERS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Model Name
                  </label>
                  <input
                    type="text"
                    value={settings.embedding.model}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        embedding: { ...settings.embedding, model: e.target.value },
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Vector Dimensions (optional)
                  </label>
                  <input
                    type="number"
                    min={16}
                    max={8192}
                    value={settings.embedding.dimensions ?? ''}
                    onChange={(e) => {
                      const val = e.target.value.trim();
                      setSettings({
                        ...settings,
                        embedding: {
                          ...settings.embedding,
                          dimensions: val === '' ? undefined : Number(val),
                        },
                      });
                    }}
                    placeholder="Auto-detect"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Max Context Tokens
                  </label>
                  <input
                    type="number"
                    value={settings.embedding.maxTokens ?? 512}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        embedding: { ...settings.embedding, maxTokens: Number(e.target.value) },
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Embedding Base URL (for Ollama / LM Studio / Compatible)
                  </label>
                  <input
                    type="text"
                    value={settings.embedding.baseUrl ?? ''}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        embedding: { ...settings.embedding, baseUrl: e.target.value },
                      })
                    }
                    placeholder="e.g., http://localhost:11434/v1"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Embedding API Key (optional)
                  </label>
                  <input
                    type="password"
                    value={settings.embedding.apiKey ?? ''}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        embedding: { ...settings.embedding, apiKey: e.target.value },
                      })
                    }
                    placeholder="Stored encrypted on server"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              </div>

              <p className="mt-3 text-[11px] text-slate-500 dark:text-slate-400">
                Leave <strong>Vector Dimensions</strong> blank to auto-detect on probe, or set a custom size (16–8192; uses API dimensions or Matryoshka L2 truncation when supported). Click <strong>Activate &amp; Probe Model</strong> then <strong>Re-Index Pending Chunks</strong> after changing dimensions.
              </p>

              {reindexStatus?.activeModel &&
                settings.embedding.dimensions &&
                reindexStatus.activeModel.dimensions !== settings.embedding.dimensions && (
                  <p className="mt-2 text-xs font-medium text-amber-700 dark:text-amber-400">
                    Configured dimension ({settings.embedding.dimensions}d) differs from the active vector table ({reindexStatus.activeModel.dimensions}d). Click <strong>Activate &amp; Probe Model</strong> to rebuild the vector space, then <strong>Re-Index Pending Chunks</strong>.
                  </p>
                )}

              {reindexStatus && (
                <div className="mt-5 grid grid-cols-2 gap-4 border-t border-slate-100 pt-4 text-xs dark:border-slate-800 sm:grid-cols-4">
                  <div>
                    <div className="text-slate-500">Active Table</div>
                    <div className="mt-0.5 font-mono font-medium text-slate-900 dark:text-slate-100">
                      {reindexStatus.activeModel?.table_name ?? 'None'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Dimensions</div>
                    <div className="mt-0.5 font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                      {reindexStatus.activeModel?.dimensions ?? '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Indexed Chunks</div>
                    <div className="mt-0.5 font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                      {reindexStatus.indexedChunks} / {reindexStatus.totalChunks}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Pending Backfill</div>
                    <div className="mt-0.5 font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                      {reindexStatus.pendingChunks}
                    </div>
                  </div>
                </div>
              )}

              {embedModels.length > 0 && (
                <div className="mt-4 text-xs text-slate-500 dark:text-slate-400">
                  Registered Spaces:{' '}
                  {embedModels
                    .map(
                      (m) =>
                        `${m.provider}/${m.model_name} (${m.dimensions}d · ${m.table_name}${m.is_active ? ' · active' : ''})`,
                    )
                    .join(' | ')}
                </div>
              )}
            </section>

            {/* Reranker & Agent Guardrails */}
            <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Reranker & Agentic Loop Guardrails
              </h3>
              <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Reranker Provider
                  </label>
                  <select
                    value={settings.reranker.provider}
                    onChange={(e) => {
                      const p = e.target.value as RerankerProviderId;
                      setSettings({
                        ...settings,
                        reranker: { ...settings.reranker, provider: p, enabled: p !== 'none' },
                      });
                    }}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    <option value="local-bm25">Local Node.js Cross-Scorer</option>
                    <option value="cohere">Cohere Rerank</option>
                    <option value="jina">Jina Rerank</option>
                    <option value="none">Disabled</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Max Agent Retries (1–5)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={settings.agent.maxIterations}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        agent: { ...settings.agent, maxIterations: Number(e.target.value) },
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Top-K Evidence Chunks
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={settings.agent.topK}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        agent: { ...settings.agent, topK: Number(e.target.value) },
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-6 border-t border-slate-100 pt-4 text-xs dark:border-slate-800">
                <label className="inline-flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={settings.agent.autoClassifyOnIngest}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        agent: { ...settings.agent, autoClassifyOnIngest: e.target.checked },
                      })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <span>Auto-classify new documents on ingest</span>
                </label>

                <label className="inline-flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={settings.agent.autoApplyClassification}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        agent: { ...settings.agent, autoApplyClassification: e.target.checked },
                      })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <span>Auto-apply AI category & tag assignments (instead of suggest-only)</span>
                </label>
              </div>
            </section>
          </div>
        )}

        {tab === 'tools' && (
          <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-blue-600" />
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Programmatic AI Agent Tool Console
              </h3>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              External or internal AI agents can call <code className="font-mono">POST /api/agent/tools/execute</code> with any of the schemas below.
            </p>

            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Select Agent Tool
                </label>
                <select
                  value={selectedTool}
                  onChange={(e) => setSelectedTool(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  {toolSchemas.map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.name}
                    </option>
                  ))}
                </select>
                <p className="mt-2 text-xs text-slate-500">
                  {toolSchemas.find((t) => t.name === selectedTool)?.description}
                </p>

                <label className="mb-1 mt-4 block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Arguments (JSON)
                </label>
                <textarea
                  rows={6}
                  value={toolArgsJson}
                  onChange={(e) => setToolArgsJson(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                <button
                  type="button"
                  onClick={handleRunTool}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-blue-600"
                >
                  <Play className="h-3.5 w-3.5" />
                  Execute Tool
                </button>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                  JSON Result
                </label>
                <pre className="h-72 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
                  {toolOutput || '// Execute a tool to inspect deterministic JSON output'}
                </pre>
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
