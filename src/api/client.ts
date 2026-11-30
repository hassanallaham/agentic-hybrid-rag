import type {
  AppSettings,
  CategoryTreeNode,
  CitationItem,
  ConversationRow,
  DocumentDetail,
  DocumentSummary,
  EmbeddingModelInfo,
  FlatCategory,
  MessageRow,
  ReindexStatus,
  TagRow,
} from '../types/api';

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    throw new Error(json?.error || `Request failed (${res.status})`);
  }
  return json as T;
}

export const api = {
  // Categories & Tags
  getCategoryTree: () =>
    apiFetch<{ tree: CategoryTreeNode[]; flat: FlatCategory[] }>('/api/categories/tree'),

  createCategory: (name: string, parentId: number | null = null) =>
    apiFetch('/api/categories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, parentId }),
    }),

  updateCategory: (id: number, updates: { name?: string; parentId?: number | null }) =>
    apiFetch(`/api/categories/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    }),

  deleteCategory: (id: number, strategy: 'reparent' | 'unassign' = 'reparent') =>
    apiFetch(`/api/categories/${id}?strategy=${strategy}`, { method: 'DELETE' }),

  getTags: () => apiFetch<{ tags: TagRow[] }>('/api/tags'),

  createTag: (name: string) =>
    apiFetch<TagRow>('/api/tags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }),

  deleteTag: (id: number) => apiFetch(`/api/tags/${id}`, { method: 'DELETE' }),

  // Documents & Posts
  listDocuments: (params: {
    categoryId?: number | null;
    tagIds?: number[];
    matchAllTags?: boolean;
    sourceType?: string;
    q?: string;
  } = {}) => {
    const qs = new URLSearchParams();
    if (params.categoryId) qs.set('categoryId', String(params.categoryId));
    if (params.tagIds && params.tagIds.length > 0) qs.set('tagIds', params.tagIds.join(','));
    if (params.matchAllTags) qs.set('matchAllTags', 'true');
    if (params.sourceType) qs.set('sourceType', params.sourceType);
    if (params.q) qs.set('q', params.q);
    return apiFetch<{ documents: DocumentSummary[]; total: number }>(`/api/documents?${qs.toString()}`);
  },

  getDocument: (id: number) => apiFetch<DocumentDetail>(`/api/documents/${id}`),

  uploadFiles: async (formData: FormData) => {
    const res = await fetch('/api/documents/upload', {
      method: 'POST',
      body: formData,
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error || 'Upload failed');
    return json as { documents: DocumentDetail[] };
  },

  ingestUrl: (payload: {
    url: string;
    title?: string;
    categoryId?: number | null;
    tagNames?: string[];
    autoClassify?: boolean;
  }) =>
    apiFetch<DocumentDetail>('/api/documents/url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  createPost: (payload: {
    title: string;
    markdownContent: string;
    categoryId?: number | null;
    tagNames?: string[];
    autoClassify?: boolean;
  }) =>
    apiFetch<DocumentDetail>('/api/posts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  updatePost: (
    id: number,
    payload: {
      title: string;
      markdownContent: string;
      categoryId?: number | null;
      tagNames?: string[];
      autoClassify?: boolean;
    },
  ) =>
    apiFetch<DocumentDetail>(`/api/posts/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  deleteDocument: (id: number) => apiFetch(`/api/documents/${id}`, { method: 'DELETE' }),

  updateDocumentTaxonomy: (
    id: number,
    payload: { categoryId: number | null; tagNames: string[] },
  ) =>
    apiFetch<DocumentDetail>(`/api/documents/${id}/taxonomy`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  classifyDocumentWithAgent: (id: number, apply = true) =>
    apiFetch<{
      applied: boolean;
      categoryId: number | null;
      categoryPath: string;
      tags: string[];
      rationale: string;
    }>(`/api/agent/classify/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apply }),
    }),

  // Chat & Conversations
  listConversations: () => apiFetch<{ conversations: ConversationRow[] }>('/api/conversations'),

  getConversation: (id: number) =>
    apiFetch<{ conversation: ConversationRow; messages: MessageRow[] }>(`/api/conversations/${id}`),

  deleteConversation: (id: number) => apiFetch(`/api/conversations/${id}`, { method: 'DELETE' }),

  // Settings & Embeddings
  getSettings: () => apiFetch<AppSettings>('/api/settings'),

  updateSettings: (patch: Partial<AppSettings>) =>
    apiFetch<AppSettings>('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),

  testProvider: (target: 'llm' | 'utilityLlm' | 'visionLlm' | 'embedding') =>
    apiFetch<{ ok: boolean; provider: string; model: string; sample?: string; dimensions?: number }>(
      '/api/settings/test-provider',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target }),
      },
    ),

  getEmbeddingStatus: () => apiFetch<ReindexStatus>('/api/embeddings/status'),
  listEmbeddingModels: () => apiFetch<{ models: EmbeddingModelInfo[] }>('/api/embeddings/models'),
  triggerReindex: () =>
    apiFetch<ReindexStatus & { processed: number }>('/api/embeddings/reindex', { method: 'POST' }),

  // Agent Tools
  getAgentToolsSchema: () => apiFetch<{ tools: any[] }>('/api/agent/tools/schema'),
  executeAgentTool: (tool: string, args: Record<string, unknown>) =>
    apiFetch<{ tool: string; result: unknown }>('/api/agent/tools/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool, arguments: args }),
    }),
};

export interface ChatStreamHandlers {
  onStatus?: (data: { step: string; iteration: number; message: string }) => void;
  onSubqueries?: (data: { iteration: number; queries: string[]; reasoning: string }) => void;
  onSearchResults?: (data: { iteration: number; count: number; newChunks: number }) => void;
  onGrade?: (data: {
    iteration: number;
    isSufficient: boolean;
    confidence: number;
    missingInformation: string | null;
  }) => void;
  onToolCall?: (data: {
    toolCallId: string;
    toolName: string;
    input: unknown;
    iteration: number;
    phase: 'retrieval' | 'synthesis';
  }) => void;
  onToolResult?: (data: {
    toolCallId: string;
    toolName: string;
    output: unknown;
    isError?: boolean;
    iteration: number;
    phase: 'retrieval' | 'synthesis';
  }) => void;
  onReasoning?: (data: { text: string }) => void;
  onCitations?: (data: { citations: CitationItem[] }) => void;
  onToken?: (data: { text: string }) => void;
  onDone?: (data: { conversationId: number; messageId: number; iterationsUsed: number }) => void;
  onError?: (data: { code: string; message: string }) => void;
}

export async function streamChat(
  payload: {
    conversationId?: number | null;
    message: string;
    filters?: {
      categoryId?: number | null;
      tagIds?: number[];
      matchAllTags?: boolean;
    };
    options?: {
      useRerank?: boolean;
      maxIterations?: number;
    };
  },
  handlers: ChatStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok || !response.body) {
    const errText = await response.text().catch(() => '');
    let parsedMsg = errText || `Chat request failed (${response.status} ${response.statusText})`;
    try {
      const json = JSON.parse(errText);
      if (json?.error) {
        parsedMsg = Array.isArray(json.details) && json.details.length > 0
          ? `${json.error} (${json.details.join(', ')})`
          : String(json.error);
      }
    } catch {
      // keep raw text
    }
    throw new Error(parsedMsg);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchBlock = (block: string) => {
    const lines = block.split('\n');
    let eventName = 'message';
    const dataParts: string[] = [];

    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice('event:'.length).trim();
      } else if (line.startsWith('data:')) {
        dataParts.push(line.slice('data:'.length).trim());
      }
    }

    if (dataParts.length === 0) return;
    const rawJson = dataParts.join('\n');
    let parsed: any;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return;
    }

    switch (eventName) {
      case 'status':
        handlers.onStatus?.(parsed);
        break;
      case 'subqueries':
        handlers.onSubqueries?.(parsed);
        break;
      case 'search_results':
        handlers.onSearchResults?.(parsed);
        break;
      case 'grade':
        handlers.onGrade?.(parsed);
        break;
      case 'tool_call':
        handlers.onToolCall?.(parsed);
        break;
      case 'tool_result':
        handlers.onToolResult?.(parsed);
        break;
      case 'reasoning':
        handlers.onReasoning?.(parsed);
        break;
      case 'citations':
        handlers.onCitations?.(parsed);
        break;
      case 'token':
        handlers.onToken?.(parsed);
        break;
      case 'done':
        handlers.onDone?.(parsed);
        break;
      case 'error':
        handlers.onError?.(parsed);
        break;
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIndex: number;
    while ((sepIndex = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, sepIndex);
      buffer = buffer.slice(sepIndex + 2);
      if (block.trim()) dispatchBlock(block);
    }
  }

  if (buffer.trim()) {
    dispatchBlock(buffer);
  }
}
