import { useEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileSearch,
  Loader2,
  MessageSquarePlus,
  Send,
  SlidersHorizontal,
  Square,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import { api, streamChat } from '../../api/client';
import type {
  AgentTraceStep,
  CitationItem,
  ConversationRow,
  FlatCategory,
  MessageRow,
  TagRow,
} from '../../types/api';
import { SourceLineViewer } from '../viewer/SourceLineViewer';

interface ChatViewProps {
  categories: FlatCategory[];
  tags: TagRow[];
  onEditPost?: (docId: number) => void;
}

interface ToolExecutionRecord {
  toolCallId: string;
  toolName: string;
  iteration: number;
  phase: 'retrieval' | 'synthesis';
  input: unknown;
  output?: unknown;
  status: 'running' | 'done' | 'error';
}

function summarizeToolOutput(toolName: string, output: unknown, status: 'running' | 'done' | 'error'): string {
  if (status === 'running') return 'Running...';
  if (status === 'error') {
    return typeof output === 'string' ? output.slice(0, 100) : 'Tool error';
  }
  if (!output || typeof output !== 'object') {
    return output !== undefined ? String(output).slice(0, 80) : 'Completed';
  }
  const obj = output as Record<string, any>;
  switch (toolName) {
    case 'rewrite_query':
      return Array.isArray(obj.subQueries)
        ? `${obj.subQueries.length} sub-quer${obj.subQueries.length === 1 ? 'y' : 'ies'}`
        : 'Rewritten';
    case 'hybrid_search':
      return `${obj.totalPool ?? 0} pool · ${obj.newChunks ?? 0} new`;
    case 'rerank_candidates':
      return Array.isArray(obj.topRanked) ? `Top ${obj.topRanked.length} reranked` : 'Reranked';
    case 'grade_results':
      return `${obj.isSufficient ? 'Sufficient' : 'Insufficient'} · ${Math.round((Number(obj.confidence) || 0) * 100)}%`;
    case 'read_document_lines':
      return obj.startLine && obj.endLine
        ? `Lines ${obj.startLine}-${obj.endLine}`
        : obj.error
          ? String(obj.error)
          : 'Lines read';
    case 'search_knowledge_base':
      return Array.isArray(output) ? `${output.length} hits` : 'Searched';
    case 'list_categories_and_tags':
      return 'Taxonomy loaded';
    default:
      return 'Completed';
  }
}

function extractSavedToolExecutions(trace: AgentTraceStep[] | null | undefined): {
  tools: ToolExecutionRecord[];
  reasoningText: string;
} {
  if (!trace || trace.length === 0) {
    return { tools: [], reasoningText: '' };
  }

  const byId = new Map<string, ToolExecutionRecord>();
  const ordered: ToolExecutionRecord[] = [];
  const reasoningParts: string[] = [];

  for (const item of trace) {
    if (item.step === 'reasoning' && item.text) {
      reasoningParts.push(item.text);
    } else if (item.step === 'tool_call' && item.toolCallId && item.toolName) {
      const rec: ToolExecutionRecord = {
        toolCallId: item.toolCallId,
        toolName: item.toolName,
        iteration: item.iteration,
        phase: item.phase ?? 'retrieval',
        input: item.input,
        status: 'running',
      };
      byId.set(item.toolCallId, rec);
      ordered.push(rec);
    } else if (item.step === 'tool_result' && item.toolCallId) {
      const existing = byId.get(item.toolCallId);
      if (existing) {
        existing.output = item.output;
        existing.status = item.isError ? 'error' : 'done';
      } else if (item.toolName) {
        const rec: ToolExecutionRecord = {
          toolCallId: item.toolCallId,
          toolName: item.toolName,
          iteration: item.iteration,
          phase: item.phase ?? 'retrieval',
          input: undefined,
          output: item.output,
          status: item.isError ? 'error' : 'done',
        };
        byId.set(item.toolCallId, rec);
        ordered.push(rec);
      }
    }
  }

  return { tools: ordered, reasoningText: reasoningParts.join('\n') };
}

function ToolCallsPanel({
  tools,
  defaultExpanded = false,
  title,
}: {
  tools: ToolExecutionRecord[];
  defaultExpanded?: boolean;
  title?: string;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [openToolIds, setOpenToolIds] = useState<Set<string>>(new Set());

  if (tools.length === 0) return null;

  const toggleItem = (id: string) => {
    setOpenToolIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50/80 dark:border-slate-800 dark:bg-slate-950/70">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-slate-700 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100"
      >
        <span className="inline-flex items-center gap-1.5">
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <Wrench className="h-3.5 w-3.5 text-slate-500" />
          <span>{title || `Tool Calls & Responses (${tools.length})`}</span>
        </span>
        <span className="tabular-nums text-[11px] text-slate-500">
          {tools.filter((t) => t.status === 'running').length > 0
            ? 'In progress'
            : `${tools.length} completed`}
        </span>
      </button>

      {expanded && (
        <div className="divide-y divide-slate-200/80 border-t border-slate-200/80 dark:divide-slate-800 dark:border-slate-800">
          {tools.map((t) => {
            const isOpen = openToolIds.has(t.toolCallId);
            const summary = summarizeToolOutput(t.toolName, t.output, t.status);
            return (
              <div key={t.toolCallId} className="px-3 py-2 text-xs">
                <button
                  type="button"
                  onClick={() => toggleItem(t.toolCallId)}
                  className="flex w-full items-center justify-between gap-2 text-left"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {t.status === 'running' ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600 dark:text-blue-400" />
                    ) : t.status === 'error' ? (
                      <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    )}
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                      {t.toolName}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      Iter {t.iteration} · {t.phase}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="max-w-[200px] truncate">{summary}</span>
                    {isOpen ? (
                      <ChevronDown className="h-3 w-3" />
                    ) : (
                      <ChevronRight className="h-3 w-3" />
                    )}
                  </div>
                </button>

                {isOpen && (
                  <div className="mt-2 grid grid-cols-1 gap-2 lg:grid-cols-2">
                    <div>
                      <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        Tool Input
                      </div>
                      <pre className="max-h-48 overflow-auto rounded border border-slate-200 bg-white p-2 font-mono text-[11px] text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                        {JSON.stringify(t.input ?? {}, null, 2)}
                      </pre>
                    </div>
                    <div>
                      <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        Tool Response
                      </div>
                      <pre className="max-h-48 overflow-auto rounded border border-slate-200 bg-white p-2 font-mono text-[11px] text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                        {t.status === 'running'
                          ? 'Waiting for tool response...'
                          : JSON.stringify(t.output ?? null, null, 2)}
                      </pre>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ReasoningPanel({
  reasoning,
  isStreaming = false,
  defaultExpanded = false,
}: {
  reasoning: string;
  isStreaming?: boolean;
  defaultExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  useEffect(() => {
    if (isStreaming && reasoning) {
      setExpanded(true);
    }
  }, [isStreaming, reasoning]);

  if (!reasoning.trim()) return null;

  return (
    <div className="rounded-lg border border-amber-200/80 bg-amber-50/50 dark:border-amber-900/60 dark:bg-amber-950/20">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-amber-900 dark:text-amber-200"
      >
        <span className="inline-flex items-center gap-1.5">
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <Brain className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
          <span>Model Reasoning</span>
        </span>
        {isStreaming && (
          <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-300">
            <Loader2 className="h-3 w-3 animate-spin" />
            Thinking...
          </span>
        )}
      </button>

      {expanded && (
        <div className="border-t border-amber-200/70 px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap text-amber-950/85 dark:border-amber-900/50 dark:text-amber-100/85">
          {reasoning}
        </div>
      )}
    </div>
  );
}

function injectCitationButtons(
  content: string,
  citations: CitationItem[],
  onOpenCitation: (docId: number, startLine: number, endLine: number) => void,
) {
  const regex = /\[([^\]\n:]+):(\d+)(?:-(\d+))?\]/g;
  const hasMatch = regex.test(content);

  if (!hasMatch) {
    return <Markdown remarkPlugins={[remarkGfm]}>{content}</Markdown>;
  }

  const normalizedMarkdown = content.replace(
    /\[([^\]\n:]+):(\d+)(?:-(\d+))?\]/g,
    (_full, title, s, e) => {
      const end = e || s;
      const found = citations.find(
        (c) => c.title.toLowerCase() === String(title).trim().toLowerCase(),
      );
      const docId = found?.documentId ?? citations[0]?.documentId;
      if (!docId) return `**${_full}**`;
      return `[${String(title).trim()}:${s}-${end}](#cite-${docId}-${s}-${end})`;
    },
  );

  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href, children }) => {
          if (href && href.startsWith('#cite-')) {
            const [, d, s, e] = href.split('-');
            const docId = Number(d);
            const start = Number(s);
            const end = Number(e);
            return (
              <button
                type="button"
                onClick={() => onOpenCitation(docId, start, end)}
                className="mx-0.5 inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 font-mono text-[11px] font-medium text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-900/60"
              >
                {children}
              </button>
            );
          }
          return (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="text-blue-600 underline hover:text-blue-700 dark:text-blue-400"
            >
              {children}
            </a>
          );
        },
      }}
    >
      {normalizedMarkdown}
    </Markdown>
  );
}

export function ChatView({ categories, tags }: ChatViewProps) {
  const [conversations, setConversations] = useState<ConversationRow[]>([]);
  const [activeConvId, setActiveConvId] = useState<number | null>(null);
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [question, setQuestion] = useState('');

  // Scope Filters
  const [filterCategoryId, setFilterCategoryId] = useState<number | null>(null);
  const [filterTagIds, setFilterTagIds] = useState<number[]>([]);
  const [matchAllTags, setMatchAllTags] = useState(false);
  const [useRerank, setUseRerank] = useState(true);
  const [showFilters, setShowFilters] = useState(false);

  // Streaming State
  const [isStreaming, setIsStreaming] = useState(false);
  const [liveStatus, setLiveStatus] = useState<string>('');
  const [liveTools, setLiveTools] = useState<ToolExecutionRecord[]>([]);
  const [liveReasoning, setLiveReasoning] = useState<string>('');
  const [liveAnswer, setLiveAnswer] = useState<string>('');
  const [liveCitations, setLiveCitations] = useState<CitationItem[]>([]);
  const [streamError, setStreamError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  // Source Citation Viewer
  const [viewerTarget, setViewerTarget] = useState<{
    documentId: number;
    startLine: number;
    endLine: number;
  } | null>(null);

  const loadConversations = async () => {
    const res = await api.listConversations();
    setConversations(res.conversations);
  };

  useEffect(() => {
    loadConversations().catch(() => {});
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, liveAnswer, liveReasoning, liveTools]);

  const openConversation = async (id: number) => {
    setActiveConvId(id);
    setStreamError(null);
    const data = await api.getConversation(id);
    setMessages(data.messages);
    setFilterCategoryId(data.conversation.filter_category_id);
    setFilterTagIds(data.conversation.filter_tag_ids ?? []);
  };

  const handleNewChat = () => {
    setActiveConvId(null);
    setMessages([]);
    setLiveAnswer('');
    setLiveReasoning('');
    setLiveTools([]);
    setLiveCitations([]);
    setStreamError(null);
  };

  const handleDeleteConversation = async (id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    await api.deleteConversation(id);
    if (activeConvId === id) {
      handleNewChat();
    }
    loadConversations().catch(() => {});
  };

  const toggleTag = (tagId: number) => {
    setFilterTagIds((prev) =>
      prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId],
    );
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const prompt = question.trim();
    if (!prompt || isStreaming) return;

    setQuestion('');
    setStreamError(null);
    setIsStreaming(true);
    setLiveStatus('Initializing agent...');
    setLiveTools([]);
    setLiveReasoning('');
    setLiveAnswer('');
    setLiveCitations([]);

    const optimisticUserMsg: MessageRow = {
      id: Date.now(),
      conversation_id: activeConvId ?? 0,
      role: 'user',
      content: prompt,
      citations: null,
      agent_trace: null,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);

    const controller = new AbortController();
    abortRef.current = controller;

    let resolvedConvId = activeConvId;

    try {
      await streamChat(
        {
          conversationId: activeConvId,
          message: prompt,
          filters: {
            categoryId: filterCategoryId,
            tagIds: filterTagIds,
            matchAllTags,
          },
          options: { useRerank },
        },
        {
          onStatus: (d) => {
            setLiveStatus(d.message);
          },
          onToolCall: (d) => {
            setLiveTools((prev) => [
              ...prev,
              {
                toolCallId: d.toolCallId,
                toolName: d.toolName,
                iteration: d.iteration,
                phase: d.phase,
                input: d.input,
                status: 'running',
              },
            ]);
          },
          onToolResult: (d) => {
            setLiveTools((prev) => {
              const idx = prev.findIndex((t) => t.toolCallId === d.toolCallId);
              if (idx === -1) {
                return [
                  ...prev,
                  {
                    toolCallId: d.toolCallId,
                    toolName: d.toolName,
                    iteration: d.iteration,
                    phase: d.phase,
                    input: undefined,
                    output: d.output,
                    status: d.isError ? 'error' : 'done',
                  },
                ];
              }
              const copy = [...prev];
              copy[idx] = {
                ...copy[idx],
                output: d.output,
                status: d.isError ? 'error' : 'done',
              };
              return copy;
            });
          },
          onReasoning: (d) => {
            setLiveReasoning((prev) => prev + d.text);
          },
          onCitations: (d) => {
            setLiveCitations(d.citations);
          },
          onToken: (d) => {
            setLiveAnswer((prev) => prev + d.text);
          },
          onDone: async (d) => {
            resolvedConvId = d.conversationId;
            setActiveConvId(d.conversationId);
            await loadConversations();
            const convData = await api.getConversation(d.conversationId);
            setMessages(convData.messages);
            setLiveAnswer('');
            setLiveReasoning('');
            setLiveTools([]);
            setLiveCitations([]);
            setLiveStatus('');
          },
          onError: (d) => {
            setStreamError(d.message);
          },
        },
        controller.signal,
      );
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        setStreamError(err?.message || 'Streaming failed.');
      }
      if (resolvedConvId) {
        api.getConversation(resolvedConvId).then((d) => setMessages(d.messages)).catch(() => {});
      }
    } finally {
      setIsStreaming(false);
      abortRef.current = null;
    }
  };

  const activeScopeSummary = useMemo(() => {
    const parts: string[] = [];
    if (filterCategoryId) {
      const cat = categories.find((c) => c.id === filterCategoryId);
      if (cat) parts.push(`Category: ${cat.path}`);
    }
    if (filterTagIds.length > 0) {
      const names = tags.filter((t) => filterTagIds.includes(t.id)).map((t) => `#${t.name}`);
      parts.push(`Tags (${matchAllTags ? 'ALL' : 'ANY'}): ${names.join(', ')}`);
    }
    return parts.join(' · ') || 'Searching entire knowledge base';
  }, [filterCategoryId, filterTagIds, matchAllTags, categories, tags]);

  return (
    <div className="flex h-full min-h-0 bg-slate-50 dark:bg-slate-950">
      {/* Left Conversation History Rail */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 md:flex">
        <div className="border-b border-slate-200 p-3 dark:border-slate-800">
          <button
            type="button"
            onClick={handleNewChat}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-700"
          >
            <MessageSquarePlus className="h-4 w-4" />
            New Research Thread
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {conversations.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-slate-400">
              No saved conversations yet. Ask a question to begin.
            </div>
          ) : (
            <div className="space-y-1">
              {conversations.map((conv) => (
                <div
                  key={conv.id}
                  onClick={() => openConversation(conv.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => e.key === 'Enter' && openConversation(conv.id)}
                  className={`group flex cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs transition-colors ${
                    activeConvId === conv.id
                      ? 'bg-slate-100 font-medium text-slate-900 dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 hover:bg-slate-50 dark:text-slate-400 dark:hover:bg-slate-800/60'
                  }`}
                >
                  <span className="truncate">{conv.title}</span>
                  <button
                    type="button"
                    onClick={(e) => handleDeleteConversation(conv.id, e)}
                    aria-label="Delete thread"
                    className="opacity-0 text-slate-400 hover:text-rose-600 group-hover:opacity-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </aside>

      {/* Center Chat Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Scope Filter Bar */}
        <div className="border-b border-slate-200 bg-white px-5 py-3 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 text-xs text-slate-600 dark:text-slate-400">
              <span className="font-medium text-slate-800 dark:text-slate-200">Scope: </span>
              <span>{activeScopeSummary}</span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={useRerank}
                  onChange={(e) => setUseRerank(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                />
                <span>Rerank</span>
              </label>
              <button
                type="button"
                onClick={() => setShowFilters((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  showFilters || filterCategoryId || filterTagIds.length > 0
                    ? 'border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Filters
              </button>
            </div>
          </div>

          {showFilters && (
            <div className="mt-3 grid grid-cols-1 gap-4 border-t border-slate-100 pt-3 dark:border-slate-800 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Category Branch (includes subcategories)
                </label>
                <select
                  value={filterCategoryId ?? ''}
                  onChange={(e) =>
                    setFilterCategoryId(e.target.value ? Number(e.target.value) : null)
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="">All Categories</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.path}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                    Filter by Tags
                  </span>
                  <div className="flex items-center gap-1 rounded bg-slate-100 p-0.5 text-[11px] dark:bg-slate-800">
                    <button
                      type="button"
                      onClick={() => setMatchAllTags(false)}
                      className={`rounded px-2 py-0.5 font-medium ${
                        !matchAllTags
                          ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                          : 'text-slate-500'
                      }`}
                    >
                      ANY
                    </button>
                    <button
                      type="button"
                      onClick={() => setMatchAllTags(true)}
                      className={`rounded px-2 py-0.5 font-medium ${
                        matchAllTags
                          ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                          : 'text-slate-500'
                      }`}
                    >
                      ALL
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {tags.length === 0 ? (
                    <span className="text-xs text-slate-400">No tags created yet</span>
                  ) : (
                    tags.map((t) => {
                      const active = filterTagIds.includes(t.id);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => toggleTag(t.id)}
                          className={`rounded-md border px-2 py-1 text-xs transition-colors ${
                            active
                              ? 'border-blue-600 bg-blue-600 text-white'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                          }`}
                        >
                          #{t.name}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Messages Feed */}
        <div className="flex-1 overflow-y-auto px-6 py-6">
          <div className="mx-auto max-w-3xl space-y-6">
            {messages.length === 0 && !isStreaming && (
              <div className="rounded-xl border border-slate-200 bg-white p-8 dark:border-slate-800 dark:bg-slate-900">
                <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                  Ask the Agentic Hybrid RAG Assistant
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                  Inspect every step live: query expansion, hybrid vector + FTS5 tool calls and JSON responses, model reasoning (when using a reasoning model), and the streamed answer with clickable line-number citations.
                </p>
                <div className="mt-5 flex flex-wrap gap-2">
                  {[
                    'Why does this system combine vector search with FTS5?',
                    'How do line-level citations and dynamic embedding spaces work?',
                    'What LLM providers and file formats are supported?',
                  ].map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      onClick={() => setQuestion(sample)}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50/50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-blue-700"
                    >
                      {sample}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((msg) => {
              const saved =
                msg.role === 'assistant'
                  ? extractSavedToolExecutions(msg.agent_trace)
                  : { tools: [], reasoningText: '' };

              return (
                <div
                  key={msg.id}
                  className={msg.role === 'user' ? 'flex justify-end' : 'space-y-3'}
                >
                  {msg.role === 'user' ? (
                    <div className="max-w-xl rounded-xl bg-slate-900 px-4 py-3 text-sm text-white dark:bg-blue-600">
                      {msg.content}
                    </div>
                  ) : (
                    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                      {saved.tools.length > 0 && (
                        <ToolCallsPanel
                          tools={saved.tools}
                          defaultExpanded={false}
                          title={`Agent Tool Execution Trace (${saved.tools.length} tools)`}
                        />
                      )}

                      {saved.reasoningText && (
                        <ReasoningPanel reasoning={saved.reasoningText} defaultExpanded={false} />
                      )}

                      <div className="prose prose-slate dark:prose-invert max-w-none text-sm leading-relaxed">
                        {injectCitationButtons(
                          msg.content,
                          msg.citations ?? [],
                          (docId, startLine, endLine) =>
                            setViewerTarget({ documentId: docId, startLine, endLine }),
                        )}
                      </div>

                      {msg.citations && msg.citations.length > 0 && (
                        <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
                          <div className="mb-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                            Verified Sources (click to inspect exact lines)
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {msg.citations.map((c) => (
                              <button
                                key={`${c.chunkId}-${c.startLine}`}
                                type="button"
                                onClick={() =>
                                  setViewerTarget({
                                    documentId: c.documentId,
                                    startLine: c.startLine,
                                    endLine: c.endLine,
                                  })
                                }
                                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 hover:border-blue-400 hover:bg-blue-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-blue-600"
                              >
                                <FileSearch className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                                <span className="font-medium">{c.title}</span>
                                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                  L{c.startLine}-{c.endLine}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Live Streaming Turn */}
            {isStreaming && (
              <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex items-center gap-2 text-xs font-medium text-blue-700 dark:text-blue-300">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{liveStatus || 'Running agentic pipeline...'}</span>
                </div>

                {liveTools.length > 0 && (
                  <ToolCallsPanel
                    tools={liveTools}
                    defaultExpanded={true}
                    title={`Live Tool Calls & Responses (${liveTools.length})`}
                  />
                )}

                {liveReasoning && (
                  <ReasoningPanel
                    reasoning={liveReasoning}
                    isStreaming={!liveAnswer}
                    defaultExpanded={true}
                  />
                )}

                {liveAnswer && (
                  <div className="prose prose-slate dark:prose-invert max-w-none text-sm leading-relaxed">
                    {injectCitationButtons(
                      liveAnswer,
                      liveCitations,
                      (docId, startLine, endLine) =>
                        setViewerTarget({ documentId: docId, startLine, endLine }),
                    )}
                  </div>
                )}

                {liveCitations.length > 0 && (
                  <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
                    <div className="mb-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                      Retrieved Sources ({liveCitations.length})
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {liveCitations.map((c) => (
                        <button
                          key={`${c.chunkId}-${c.startLine}`}
                          type="button"
                          onClick={() =>
                            setViewerTarget({
                              documentId: c.documentId,
                              startLine: c.startLine,
                              endLine: c.endLine,
                            })
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 hover:border-blue-400 hover:bg-blue-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                        >
                          <FileSearch className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                          <span className="font-medium">{c.title}</span>
                          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            L{c.startLine}-{c.endLine}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {streamError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
                {streamError}
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        </div>

        {/* Prompt Input */}
        <form
          onSubmit={handleSend}
          className="border-t border-slate-200 bg-white px-6 py-4 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="mx-auto flex max-w-3xl items-center gap-3">
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask a question across your posts, uploaded PDFs, Markdown, and web articles..."
              className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-900"
            />
            {isStreaming ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-rose-700 whitespace-nowrap"
              >
                <Square className="h-3.5 w-3.5" />
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!question.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
              >
                <Send className="h-4 w-4" />
                Ask Agent
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Right Split-Pane Source Line Viewer */}
      {viewerTarget && (
        <div className="w-full shrink-0 border-l border-slate-200 dark:border-slate-800 lg:w-[460px] xl:w-[540px]">
          <SourceLineViewer
            documentId={viewerTarget.documentId}
            highlightStart={viewerTarget.startLine}
            highlightEnd={viewerTarget.endLine}
            onClose={() => setViewerTarget(null)}
          />
        </div>
      )}
    </div>
  );
}
