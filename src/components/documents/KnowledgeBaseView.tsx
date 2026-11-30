import { useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  Globe,
  PenSquare,
  Search,
  Sparkles,
  Tag,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from '../../api/client';
import type {
  CategoryTreeNode,
  DocumentDetail,
  DocumentSummary,
  FlatCategory,
  TagRow,
} from '../../types/api';
import { SourceLineViewer } from '../viewer/SourceLineViewer';

interface KnowledgeBaseViewProps {
  tree: CategoryTreeNode[];
  flatCategories: FlatCategory[];
  tags: TagRow[];
  documents: DocumentSummary[];
  loading: boolean;
  selectedCategoryId: number | null;
  selectedTagIds: number[];
  matchAllTags: boolean;
  searchQuery: string;
  onSelectCategory: (id: number | null) => void;
  onToggleTag: (id: number) => void;
  onSetMatchAllTags: (v: boolean) => void;
  onSetSearchQuery: (q: string) => void;
  onRefresh: () => Promise<void>;
  onOpenPostEditor: (doc?: DocumentDetail) => void;
}

export function KnowledgeBaseView({
  tree,
  flatCategories,
  tags,
  documents,
  loading,
  selectedCategoryId,
  selectedTagIds,
  matchAllTags,
  searchQuery,
  onSelectCategory,
  onToggleTag,
  onSetMatchAllTags,
  onSetSearchQuery,
  onRefresh,
  onOpenPostEditor,
}: KnowledgeBaseViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());

  // Category creation modal/inline state
  const [newCatName, setNewCatName] = useState('');
  const [newCatParentId, setNewCatParentId] = useState<number | null>(null);
  const [taxonomyError, setTaxonomyError] = useState<string | null>(null);

  // Upload & URL ingest state
  const [uploading, setUploading] = useState(false);
  const [pdfTier, setPdfTier] = useState<'auto' | 'text' | 'vision' | 'ocr'>('auto');
  const [autoClassifyOnAction, setAutoClassifyOnAction] = useState(false);
  const [urlModalOpen, setUrlModalOpen] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [urlTitle, setUrlTitle] = useState('');
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Selected document viewer & inline taxonomy editor
  const [inspectedDocId, setInspectedDocId] = useState<number | null>(null);
  const [classifyingId, setClassifyingId] = useState<number | null>(null);
  const [editingTaxonomyDoc, setEditingTaxonomyDoc] = useState<DocumentSummary | null>(null);
  const [editCatId, setEditCatId] = useState<number | null>(null);
  const [editTagsText, setEditTagsText] = useState('');

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCatName.trim()) return;
    setTaxonomyError(null);
    try {
      await api.createCategory(newCatName.trim(), newCatParentId);
      setNewCatName('');
      await onRefresh();
    } catch (err) {
      setTaxonomyError(err instanceof Error ? err.message : 'Failed to create category');
    }
  };

  const handleDeleteCategory = async (id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setTaxonomyError(null);
    try {
      await api.deleteCategory(id, 'reparent');
      if (selectedCategoryId === id) onSelectCategory(null);
      await onRefresh();
    } catch (err) {
      setTaxonomyError(err instanceof Error ? err.message : 'Failed to delete category');
    }
  };

  const handleFileUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setUploading(true);
    setActionError(null);
    setActionMsg(null);
    try {
      const fd = new FormData();
      Array.from(fileList).forEach((f) => fd.append('files', f));
      if (selectedCategoryId) fd.append('categoryId', String(selectedCategoryId));
      fd.append('pdfTier', pdfTier);
      fd.append('autoClassify', String(autoClassifyOnAction));

      const res = await api.uploadFiles(fd);
      setActionMsg(`Uploaded & indexed ${res.documents.length} file(s).`);
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleUrlIngest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    setUploading(true);
    setActionError(null);
    setActionMsg(null);
    try {
      const doc = await api.ingestUrl({
        url: urlInput.trim(),
        title: urlTitle.trim() || undefined,
        categoryId: selectedCategoryId,
        autoClassify: autoClassifyOnAction,
      });
      setUrlModalOpen(false);
      setUrlInput('');
      setUrlTitle('');
      setActionMsg(`Fetched and indexed "${doc.title}".`);
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'URL ingestion failed');
    } finally {
      setUploading(false);
    }
  };

  const handleAutoClassify = async (docId: number) => {
    setClassifyingId(docId);
    setActionError(null);
    try {
      const outcome = await api.classifyDocumentWithAgent(docId, true);
      setActionMsg(
        `AI Agent assigned ${outcome.categoryPath || 'Uncategorized'} · tags: ${outcome.tags.join(', ')}`,
      );
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'AI classification failed');
    } finally {
      setClassifyingId(null);
    }
  };

  const handleSaveDocTaxonomy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTaxonomyDoc) return;
    try {
      const tagNames = editTagsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await api.updateDocumentTaxonomy(editingTaxonomyDoc.id, {
        categoryId: editCatId,
        tagNames,
      });
      setEditingTaxonomyDoc(null);
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update taxonomy');
    }
  };

  const handleDeleteDoc = async (id: number) => {
    setActionError(null);
    await api.deleteDocument(id);
    if (inspectedDocId === id) setInspectedDocId(null);
    await onRefresh();
  };

  const renderTreeNodes = (nodes: CategoryTreeNode[], depth = 0) =>
    nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const isExpanded = expandedIds.has(node.id) || depth === 0;
      const isSelected = selectedCategoryId === node.id;

      return (
        <div key={node.id}>
          <div
            onClick={() => onSelectCategory(isSelected ? null : node.id)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === 'Enter' && onSelectCategory(isSelected ? null : node.id)}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            className={`group flex cursor-pointer items-center justify-between gap-1.5 rounded-md py-1.5 pr-2 text-xs transition-colors ${
              isSelected
                ? 'bg-blue-50 font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70'
            }`}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {hasChildren ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleExpand(node.id);
                  }}
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              )}
              <span className="truncate">{node.name}</span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <span className="tabular-nums text-[11px] text-slate-400">{node.totalCount}</span>
              <button
                type="button"
                onClick={(e) => handleDeleteCategory(node.id, e)}
                aria-label={`Delete ${node.name}`}
                className="opacity-0 text-slate-400 hover:text-rose-600 group-hover:opacity-100"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>

          {hasChildren && isExpanded && renderTreeNodes(node.children, depth + 1)}
        </div>
      );
    });

  return (
    <div className="flex h-full min-h-0 bg-slate-50 dark:bg-slate-950">
      {/* Left Taxonomy Sidebar */}
      <aside className="hidden w-72 shrink-0 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:flex">
        <div className="border-b border-slate-200 p-4 dark:border-slate-800">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Category Hierarchy
            </h3>
            {selectedCategoryId && (
              <button
                type="button"
                onClick={() => onSelectCategory(null)}
                className="text-xs text-blue-600 hover:underline dark:text-blue-400"
              >
                Clear
              </button>
            )}
          </div>

          <div className="mt-3 max-h-64 space-y-0.5 overflow-y-auto">
            {tree.length === 0 ? (
              <p className="text-xs text-slate-400">No categories yet.</p>
            ) : (
              renderTreeNodes(tree)
            )}
          </div>

          <form onSubmit={handleCreateCategory} className="mt-3 space-y-2 border-t border-slate-100 pt-3 dark:border-slate-800">
            <input
              type="text"
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              placeholder="New category name"
              className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <div className="flex gap-1.5">
              <select
                value={newCatParentId ?? ''}
                onChange={(e) => setNewCatParentId(e.target.value ? Number(e.target.value) : null)}
                className="min-w-0 flex-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              >
                <option value="">Root level</option>
                {flatCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    Under: {c.path}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-700 whitespace-nowrap"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                Add
              </button>
            </div>
            {taxonomyError && (
              <p className="text-[11px] text-rose-600 dark:text-rose-400">{taxonomyError}</p>
            )}
          </form>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Multi-Tags
            </h3>
            <div className="flex items-center gap-1 rounded bg-slate-100 p-0.5 text-[11px] dark:bg-slate-800">
              <button
                type="button"
                onClick={() => onSetMatchAllTags(false)}
                className={`rounded px-1.5 py-0.5 font-medium ${
                  !matchAllTags ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100' : 'text-slate-500'
                }`}
              >
                ANY
              </button>
              <button
                type="button"
                onClick={() => onSetMatchAllTags(true)}
                className={`rounded px-1.5 py-0.5 font-medium ${
                  matchAllTags ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100' : 'text-slate-500'
                }`}
              >
                ALL
              </button>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap gap-1.5">
            {tags.length === 0 ? (
              <p className="text-xs text-slate-400">No tags yet.</p>
            ) : (
              tags.map((t) => {
                const active = selectedTagIds.includes(t.id);
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onToggleTag(t.id)}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors ${
                      active
                        ? 'border-blue-600 bg-blue-600 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                    }`}
                  >
                    <span>#{t.name}</span>
                    <span className="tabular-nums opacity-70">{t.documentCount}</span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Toolbar & Ingestion Controls */}
        <div className="border-b border-slate-200 bg-white px-6 py-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="relative min-w-[240px] flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => onSetSearchQuery(e.target.value)}
                placeholder="Filter documents by title or content..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={pdfTier}
                onChange={(e) => setPdfTier(e.target.value as any)}
                title="PDF Extraction Tier"
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <option value="auto">PDF: Auto</option>
                <option value="text">PDF: Text (pdfjs)</option>
                <option value="vision">PDF: Vision LLM</option>
                <option value="ocr">PDF: Offline OCR</option>
              </select>

              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-2 text-xs text-slate-700 dark:border-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={autoClassifyOnAction}
                  onChange={(e) => setAutoClassifyOnAction(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                />
                <span>AI Auto-Tag</span>
              </label>

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.md,.markdown,.txt,.log,.csv,.json,.ts,.tsx,.js,.jsx,.html,.htm,.png,.jpg,.jpeg,.webp,.gif"
                onChange={(e) => handleFileUpload(e.target.files)}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 whitespace-nowrap"
              >
                <Upload className="h-3.5 w-3.5" />
                {uploading ? 'Processing...' : 'Upload Files'}
              </button>

              <button
                type="button"
                onClick={() => setUrlModalOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 whitespace-nowrap"
              >
                <Globe className="h-3.5 w-3.5" />
                Fetch URL
              </button>

              <button
                type="button"
                onClick={() => onOpenPostEditor()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap"
              >
                <PenSquare className="h-3.5 w-3.5" />
                Write Post
              </button>
            </div>
          </div>

          {urlModalOpen && (
            <form
              onSubmit={handleUrlIngest}
              className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4 dark:border-slate-800"
            >
              <input
                type="url"
                required
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://example.com/article"
                className="min-w-[260px] flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
              <input
                type="text"
                value={urlTitle}
                onChange={(e) => setUrlTitle(e.target.value)}
                placeholder="Optional custom title"
                className="w-48 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
              <button
                type="submit"
                disabled={uploading}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-blue-600"
              >
                {uploading ? 'Fetching...' : 'Ingest Page'}
              </button>
            </form>
          )}

          {actionMsg && (
            <div className="mt-3 text-xs text-emerald-700 dark:text-emerald-400">{actionMsg}</div>
          )}
          {actionError && (
            <div className="mt-3 text-xs text-rose-600 dark:text-rose-400">{actionError}</div>
          )}
        </div>

        {/* Document List */}
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleFileUpload(e.dataTransfer.files);
          }}
          className="flex-1 overflow-y-auto p-6"
        >
          {loading ? (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-16 animate-pulse rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
                />
              ))}
            </div>
          ) : documents.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-12 text-center dark:border-slate-700 dark:bg-slate-900">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                No documents match the current filters
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Drag and drop PDFs, Markdown, text, code, or images here, fetch a web URL, or write a post.
              </p>
              <button
                type="button"
                onClick={() => onOpenPostEditor()}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                <PenSquare className="h-3.5 w-3.5" />
                Write First Post
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
              {documents.map((doc) => (
                <div
                  key={doc.id}
                  onClick={() => setInspectedDocId(doc.id)}
                  className={`flex cursor-pointer flex-wrap items-center justify-between gap-4 px-5 py-3.5 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50 ${
                    inspectedDocId === doc.id ? 'bg-blue-50/40 dark:bg-blue-950/20' : ''
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {doc.title}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                      <span className="uppercase">{doc.source_type}</span>
                      <span aria-hidden="true">·</span>
                      <span>{doc.category_path || 'Uncategorized'}</span>
                      {doc.tags.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{doc.tags.map((t) => `#${t.name}`).join(', ')}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{doc.chunk_count} chunks</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{doc.line_count} lines</span>
                    </div>
                  </div>

                  <div
                    className="flex items-center gap-2 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setEditingTaxonomyDoc(doc);
                        setEditCatId(doc.category_id);
                        setEditTagsText(doc.tags.map((t) => t.name).join(', '));
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap"
                    >
                      <Tag className="h-3 w-3" />
                      Categorize
                    </button>

                    <button
                      type="button"
                      disabled={classifyingId === doc.id}
                      onClick={() => handleAutoClassify(doc.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/70 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300 whitespace-nowrap"
                    >
                      <Sparkles className="h-3 w-3" />
                      {classifyingId === doc.id ? 'Classifying...' : 'AI Classify'}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDeleteDoc(doc.id)}
                      aria-label={`Delete ${doc.title}`}
                      className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Inline Taxonomy Edit Bar */}
          {editingTaxonomyDoc && (
            <form
              onSubmit={handleSaveDocTaxonomy}
              className="mt-4 flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
            >
              <div className="min-w-[200px] flex-1">
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Category for "{editingTaxonomyDoc.title}"
                </label>
                <select
                  value={editCatId ?? ''}
                  onChange={(e) => setEditCatId(e.target.value ? Number(e.target.value) : null)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="">Uncategorized</option>
                  {flatCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.path}
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-[220px] flex-1">
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Tags (comma-separated)
                </label>
                <input
                  type="text"
                  value={editTagsText}
                  onChange={(e) => setEditTagsText(e.target.value)}
                  placeholder="rag, sqlite, architecture"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setEditingTaxonomyDoc(null)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                >
                  Save Taxonomy
                </button>
              </div>
            </form>
          )}
        </div>
      </div>

      {/* Right Source & Chunk Inspector */}
      {inspectedDocId && (
        <div className="w-full shrink-0 border-l border-slate-200 dark:border-slate-800 lg:w-[480px] xl:w-[560px]">
          <SourceLineViewer
            documentId={inspectedDocId}
            onClose={() => setInspectedDocId(null)}
            onEditPost={(doc) => onOpenPostEditor(doc)}
          />
        </div>
      )}
    </div>
  );
}
