import { useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Save, Sparkles, X } from 'lucide-react';
import { api } from '../../api/client';
import type { DocumentDetail, FlatCategory, TagRow } from '../../types/api';

interface PostEditorViewProps {
  editingPost?: DocumentDetail | null;
  categories: FlatCategory[];
  tags: TagRow[];
  onSaved: (doc: DocumentDetail) => void;
  onCancel?: () => void;
}

export function PostEditorView({
  editingPost,
  categories,
  tags,
  onSaved,
  onCancel,
}: PostEditorViewProps) {
  const [title, setTitle] = useState(editingPost?.title ?? '');
  const [markdownContent, setMarkdownContent] = useState(
    editingPost?.markdown_content ??
      '# New Knowledge Post\n\nWrite structured Markdown here. Headings, tables, and code blocks are automatically line-indexed for exact citations.\n',
  );
  const [categoryId, setCategoryId] = useState<number | null>(editingPost?.category_id ?? null);
  const [selectedTags, setSelectedTags] = useState<string[]>(
    editingPost?.tags.map((t) => t.name) ?? [],
  );
  const [tagInput, setTagInput] = useState('');
  const [autoClassify, setAutoClassify] = useState(false);
  const [tab, setTab] = useState<'write' | 'preview' | 'split'>('split');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (editingPost) {
      setTitle(editingPost.title);
      setMarkdownContent(editingPost.markdown_content);
      setCategoryId(editingPost.category_id);
      setSelectedTags(editingPost.tags.map((t) => t.name));
    }
  }, [editingPost]);

  const addTag = (raw: string) => {
    const clean = raw.trim().toLowerCase();
    if (clean && !selectedTags.includes(clean)) {
      setSelectedTags([...selectedTags, clean]);
    }
    setTagInput('');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !markdownContent.trim()) {
      setError('Both title and Markdown content are required.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const payload = {
        title: title.trim(),
        markdownContent,
        categoryId,
        tagNames: selectedTags,
        autoClassify,
      };
      const saved = editingPost
        ? await api.updatePost(editingPost.id, payload)
        : await api.createPost(payload);
      onSaved(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save post');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSave} className="flex h-full flex-col bg-white dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-6 py-4 dark:border-slate-800">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {editingPost ? 'Edit Knowledge Post' : 'Write Knowledge Post'}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Posts are chunked, line-indexed, and embedded into the hybrid search store immediately on save.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
          >
            <Save className="h-4 w-4" />
            {saving ? 'Indexing...' : editingPost ? 'Update & Re-Index' : 'Save & Index'}
          </button>
        </div>
      </div>

      {error && (
        <div className="border-b border-rose-200 bg-rose-50 px-6 py-2.5 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 border-b border-slate-200 bg-slate-50/60 px-6 py-4 dark:border-slate-800 dark:bg-slate-950/30 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
            Post Title
          </label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g., SQLite Hybrid Search Architecture"
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>

        <div className="lg:col-span-3">
          <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
            Category (Single Branch)
          </label>
          <select
            value={categoryId ?? ''}
            onChange={(e) => setCategoryId(e.target.value ? Number(e.target.value) : null)}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          >
            <option value="">Uncategorized</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.path}
              </option>
            ))}
          </select>
        </div>

        <div className="lg:col-span-4">
          <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
            Multi-Tags
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={tagInput}
              list="existing-tags-datalist"
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault();
                  addTag(tagInput);
                }
              }}
              placeholder="Add tag + Enter"
              className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
            <datalist id="existing-tags-datalist">
              {tags.map((t) => (
                <option key={t.id} value={t.name} />
              ))}
            </datalist>
            <button
              type="button"
              onClick={() => addTag(tagInput)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              Add
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 lg:col-span-12">
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
            {selectedTags.length === 0 ? (
              <span>No tags assigned</span>
            ) : (
              selectedTags.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setSelectedTags(selectedTags.filter((x) => x !== t))}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 hover:border-rose-300 hover:text-rose-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <span>#{t}</span>
                  <X className="h-3 w-3" />
                </button>
              ))
            )}
          </div>

          <div className="flex items-center gap-4">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={autoClassify}
                onChange={(e) => setAutoClassify(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              <Sparkles className="h-3.5 w-3.5 text-blue-600" />
              <span>Let AI Agent suggest/apply category & tags on save</span>
            </label>

            <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-0.5 dark:bg-slate-800">
              {(['write', 'split', 'preview'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setTab(m)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
                    tab === m
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-slate-200 dark:divide-slate-800 lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        {(tab === 'write' || tab === 'split') && (
          <div className={tab === 'write' ? 'col-span-2 flex flex-col' : 'flex flex-col'}>
            <textarea
              value={markdownContent}
              onChange={(e) => setMarkdownContent(e.target.value)}
              spellCheck={false}
              className="h-full min-h-[360px] w-full flex-1 resize-none bg-white p-6 font-mono text-sm leading-6 text-slate-900 focus:outline-none dark:bg-slate-900 dark:text-slate-100"
              placeholder="Write your Markdown post..."
            />
          </div>
        )}

        {(tab === 'preview' || tab === 'split') && (
          <div
            className={`overflow-y-auto p-6 ${tab === 'preview' ? 'col-span-2' : ''}`}
          >
            <div className="prose prose-slate dark:prose-invert max-w-none text-sm leading-relaxed">
              <Markdown remarkPlugins={[remarkGfm]}>{markdownContent}</Markdown>
            </div>
          </div>
        )}
      </div>
    </form>
  );
}
