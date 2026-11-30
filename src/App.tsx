import { useCallback, useEffect, useState } from 'react';
import {
  Database,
  Layers,
  MessageSquareText,
  Moon,
  PenSquare,
  Settings,
  Sun,
} from 'lucide-react';
import { api } from './api/client';
import { ChatView } from './components/chat/ChatView';
import { KnowledgeBaseView } from './components/documents/KnowledgeBaseView';
import { PostEditorView } from './components/documents/PostEditorView';
import { SettingsView } from './components/settings/SettingsView';
import type {
  CategoryTreeNode,
  DocumentDetail,
  DocumentSummary,
  FlatCategory,
  TagRow,
} from './types/api';

type WorkspaceTab = 'chat' | 'kb' | 'editor' | 'settings';

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('chat');
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('rag_theme') === 'dark';
    } catch {
      return false;
    }
  });

  // Shared Taxonomy & Document State
  const [tree, setTree] = useState<CategoryTreeNode[]>([]);
  const [flatCategories, setFlatCategories] = useState<FlatCategory[]>([]);
  const [tags, setTags] = useState<TagRow[]>([]);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [totalDocs, setTotalDocs] = useState(0);
  const [loadingDocs, setLoadingDocs] = useState(true);

  // Knowledge Base Filters
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(null);
  const [selectedTagIds, setSelectedTagIds] = useState<number[]>([]);
  const [matchAllTags, setMatchAllTags] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Post Editing State
  const [editingPost, setEditingPost] = useState<DocumentDetail | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try {
      localStorage.setItem('rag_theme', darkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage errors
    }
  }, [darkMode]);

  const refreshTaxonomy = useCallback(async () => {
    const [catRes, tagRes] = await Promise.all([api.getCategoryTree(), api.getTags()]);
    setTree(catRes.tree);
    setFlatCategories(catRes.flat);
    setTags(tagRes.tags);
  }, []);

  const refreshDocuments = useCallback(async () => {
    setLoadingDocs(true);
    try {
      const res = await api.listDocuments({
        categoryId: selectedCategoryId,
        tagIds: selectedTagIds,
        matchAllTags,
        q: searchQuery.trim() || undefined,
      });
      setDocuments(res.documents);
      setTotalDocs(res.total);
    } finally {
      setLoadingDocs(false);
    }
  }, [selectedCategoryId, selectedTagIds, matchAllTags, searchQuery]);

  const refreshAll = useCallback(async () => {
    await Promise.all([refreshTaxonomy(), refreshDocuments()]);
  }, [refreshTaxonomy, refreshDocuments]);

  useEffect(() => {
    refreshTaxonomy().catch(() => {});
  }, [refreshTaxonomy]);

  useEffect(() => {
    refreshDocuments().catch(() => {});
  }, [refreshDocuments]);

  const handleToggleTag = (tagId: number) => {
    setSelectedTagIds((prev) =>
      prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId],
    );
  };

  const handleOpenPostEditor = (doc?: DocumentDetail) => {
    setEditingPost(doc ?? null);
    setActiveTab('editor');
  };

  const handleEditPostById = async (docId: number) => {
    try {
      const detail = await api.getDocument(docId);
      setEditingPost(detail);
      setActiveTab('editor');
    } catch {
      // Ignore fetch errors
    }
  };

  const handlePostSaved = async () => {
    setEditingPost(null);
    await refreshAll();
    setActiveTab('kb');
  };

  const navItems: Array<{ id: WorkspaceTab; label: string; icon: typeof MessageSquareText }> = [
    { id: 'chat', label: 'Ask Agent', icon: MessageSquareText },
    { id: 'kb', label: 'Knowledge Base', icon: Database },
    { id: 'editor', label: editingPost ? 'Edit Post' : 'Write Post', icon: PenSquare },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  return (
    <div className="flex h-screen flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* 3-Zone Top Navigation Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white px-5 dark:border-slate-800 dark:bg-slate-900">
        {/* Left: Identity */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white dark:bg-blue-600">
            <Layers className="h-4 w-4" />
          </div>
          <div className="leading-tight">
            <h1 className="text-sm font-bold tracking-tight text-slate-900 dark:text-slate-100">
              Agentic Hybrid RAG
            </h1>
            <p className="hidden text-[11px] text-slate-500 dark:text-slate-400 sm:block">
              SQLite Vector + FTS5 · Line-Cited Research
            </p>
          </div>
        </div>

        {/* Center: Primary Workspace Tabs */}
        <nav
          aria-label="Primary Workspace"
          className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id !== 'editor' && editingPost) {
                    setEditingPost(null);
                  }
                  setActiveTab(item.id);
                  if (item.id === 'kb' || item.id === 'chat') {
                    refreshAll().catch(() => {});
                  }
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Right: Corpus Summary & Theme Toggle */}
        <div className="flex items-center gap-3 shrink-0">
          <div className="hidden items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 md:flex">
            <span className="tabular-nums font-medium text-slate-700 dark:text-slate-300">
              {totalDocs} docs
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{flatCategories.length} categories</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{tags.length} tags</span>
          </div>

          <button
            type="button"
            onClick={() => setDarkMode((d) => !d)}
            aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      {/* Main Workspace */}
      <main className="min-h-0 flex-1">
        {activeTab === 'chat' && (
          <ChatView
            categories={flatCategories}
            tags={tags}
            onEditPost={handleEditPostById}
          />
        )}

        {activeTab === 'kb' && (
          <KnowledgeBaseView
            tree={tree}
            flatCategories={flatCategories}
            tags={tags}
            documents={documents}
            loading={loadingDocs}
            selectedCategoryId={selectedCategoryId}
            selectedTagIds={selectedTagIds}
            matchAllTags={matchAllTags}
            searchQuery={searchQuery}
            onSelectCategory={setSelectedCategoryId}
            onToggleTag={handleToggleTag}
            onSetMatchAllTags={setMatchAllTags}
            onSetSearchQuery={setSearchQuery}
            onRefresh={refreshAll}
            onOpenPostEditor={handleOpenPostEditor}
          />
        )}

        {activeTab === 'editor' && (
          <PostEditorView
            editingPost={editingPost}
            categories={flatCategories}
            tags={tags}
            onSaved={handlePostSaved}
            onCancel={() => {
              setEditingPost(null);
              setActiveTab('kb');
            }}
          />
        )}

        {activeTab === 'settings' && <SettingsView />}
      </main>
    </div>
  );
}
