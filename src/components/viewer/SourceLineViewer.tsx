import { useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ExternalLink, FileText, X } from 'lucide-react';
import { api } from '../../api/client';
import type { DocumentDetail } from '../../types/api';

interface SourceLineViewerProps {
  documentId: number;
  highlightStart?: number | null;
  highlightEnd?: number | null;
  onClose?: () => void;
  onEditPost?: (doc: DocumentDetail) => void;
}

export function SourceLineViewer({
  documentId,
  highlightStart = null,
  highlightEnd = null,
  onClose,
  onEditPost,
}: SourceLineViewerProps) {
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'lines' | 'rendered' | 'chunks'>('lines');
  const lineRefs = useRef<Record<number, HTMLDivElement | null>>({});

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    api
      .getDocument(documentId)
      .then((data) => {
        if (!active) return;
        setDoc(data);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Failed to load document');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [documentId]);

  useEffect(() => {
    if (!doc || !highlightStart || mode !== 'lines') return;
    const el = lineRefs.current[highlightStart];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [doc, highlightStart, highlightEnd, mode]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-sm text-slate-500 dark:text-slate-400">
        Loading source document...
      </div>
    );
  }

  if (error || !doc) {
    return (
      <div className="p-6 text-sm text-rose-600 dark:text-rose-400">
        {error || 'Document unavailable.'}
      </div>
    );
  }

  const lines = doc.markdown_content.split('\n');

  return (
    <div className="flex h-full flex-col bg-white dark:bg-slate-900">
      <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 shrink-0 text-slate-500" />
            <h3 className="truncate text-base font-semibold text-slate-900 dark:text-slate-100">
              {doc.title}
            </h3>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
            <span className="capitalize">{doc.source_type}</span>
            <span aria-hidden="true">·</span>
            <span>{doc.category_path || 'Uncategorized'}</span>
            {doc.tags.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>{doc.tags.map((t) => `#${t.name}`).join(', ')}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{doc.line_count} lines</span>
            {highlightStart && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono font-medium text-blue-600 dark:text-blue-400">
                  Cited L{highlightStart}–L{highlightEnd ?? highlightStart}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {doc.source_url && (
            <a
              href={doc.source_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Source
            </a>
          )}
          {doc.source_type === 'post' && onEditPost && (
            <button
              type="button"
              onClick={() => onEditPost(doc)}
              className="rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              Edit Post
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close source viewer"
              className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50/70 px-5 py-2 dark:border-slate-800 dark:bg-slate-950/40">
        <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-0.5 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => setMode('lines')}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'lines'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            Source Lines
          </button>
          <button
            type="button"
            onClick={() => setMode('rendered')}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'rendered'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            Rendered View
          </button>
          <button
            type="button"
            onClick={() => setMode('chunks')}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'chunks'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            Chunks ({doc.chunks.length})
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {mode === 'lines' && (
          <div className="py-3 font-mono text-[13px] leading-6">
            {lines.map((lineText, idx) => {
              const lineNum = idx + 1;
              const isHighlighted =
                highlightStart !== null &&
                lineNum >= highlightStart &&
                lineNum <= (highlightEnd ?? highlightStart);
              return (
                <div
                  key={lineNum}
                  ref={(el) => {
                    lineRefs.current[lineNum] = el;
                  }}
                  className={`flex px-4 transition-colors ${
                    isHighlighted
                      ? 'bg-amber-100/80 text-slate-950 dark:bg-amber-900/35 dark:text-amber-50'
                      : 'text-slate-800 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <span
                    className={`w-12 shrink-0 select-none pr-4 text-right tabular-nums ${
                      isHighlighted
                        ? 'font-semibold text-amber-800 dark:text-amber-300'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {lineNum}
                  </span>
                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                    {lineText || ' '}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {mode === 'rendered' && (
          <div className="prose prose-slate dark:prose-invert max-w-none p-6 text-sm leading-relaxed">
            <Markdown remarkPlugins={[remarkGfm]}>{doc.markdown_content}</Markdown>
          </div>
        )}

        {mode === 'chunks' && (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {doc.chunks.map((chunk) => (
              <div key={chunk.id} className="p-4">
                <div className="mb-2 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-mono font-medium text-slate-700 dark:text-slate-300">
                    Chunk #{chunk.chunk_index + 1} · Lines {chunk.start_line}–{chunk.end_line}
                  </span>
                  <span className="tabular-nums">{chunk.token_count} tokens</span>
                </div>
                {chunk.heading_path && (
                  <div className="mb-1.5 text-xs text-slate-500 dark:text-slate-400">
                    Section: {chunk.heading_path}
                  </div>
                )}
                <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
                  {chunk.contextual_content}
                </pre>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
