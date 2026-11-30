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

export interface CategoryTreeNode {
  id: number;
  name: string;
  parent_id: number | null;
  path: string;
  directCount: number;
  totalCount: number;
  children: CategoryTreeNode[];
}

export interface FlatCategory {
  id: number;
  name: string;
  parent_id: number | null;
  path: string;
}

export interface TagRow {
  id: number;
  name: string;
  documentCount: number;
}

export interface DocumentTagLink {
  id: number;
  name: string;
  assigned_by: string;
}

export interface DocumentSummary {
  id: number;
  title: string;
  source_type: string;
  file_path: string | null;
  source_url: string | null;
  mime_type: string | null;
  sha256: string | null;
  category_id: number | null;
  category_path: string;
  status: string;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  chunk_count: number;
  line_count: number;
  tags: DocumentTagLink[];
  ai_classification: {
    applied: boolean;
    categoryId: number | null;
    categoryPath: string;
    tags: string[];
    rationale: string;
  } | null;
}

export interface DocumentChunk {
  id: number;
  chunk_index: number;
  heading_path: string;
  content: string;
  contextual_content: string;
  start_line: number;
  end_line: number;
  token_count: number;
}

export interface DocumentDetail extends DocumentSummary {
  markdown_content: string;
  frontmatter: Record<string, any> | null;
  chunks: DocumentChunk[];
}

export interface CitationItem {
  chunkId: number;
  documentId: number;
  title: string;
  categoryPath: string;
  startLine: number;
  endLine: number;
  snippet: string;
  score: number;
}

export interface ConversationRow {
  id: number;
  title: string;
  filter_category_id: number | null;
  filter_tag_ids: number[];
  created_at: string;
  updated_at: string;
}

export interface AgentTraceStep {
  step: 'rewrite' | 'search' | 'grade' | 'guardrail_exit' | 'tool_call' | 'tool_result' | 'reasoning';
  iteration: number;
  phase?: 'retrieval' | 'synthesis';
  toolCallId?: string;
  toolName?: string;
  input?: unknown;
  output?: unknown;
  isError?: boolean;
  text?: string;
  queries?: string[];
  reasoning?: string;
  isSufficient?: boolean;
  confidence?: number;
}

export interface MessageRow {
  id: number;
  conversation_id: number;
  role: 'user' | 'assistant';
  content: string;
  citations: CitationItem[] | null;
  agent_trace: AgentTraceStep[] | null;
  created_at: string;
}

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

export interface EmbeddingModelInfo {
  id: number;
  provider: string;
  model_name: string;
  dimensions: number;
  max_tokens: number;
  table_name: string;
  is_active: boolean | number;
}

export interface ReindexStatus {
  activeModel: EmbeddingModelInfo | null;
  totalChunks: number;
  indexedChunks: number;
  pendingChunks: number;
  isRunning: boolean;
}
