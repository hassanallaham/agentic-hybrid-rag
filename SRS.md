# Software Requirements Specification (SRS)
## `agentic-hybrid-rag` — Local-First Agentic Hybrid RAG Knowledge Platform

**Version:** 2.0  
**Status:** Production Specification  
**Primary Runtime:** Pure Node.js (Zero Python Dependencies) + React SPA  

---

## 1. Introduction

### 1.1 Purpose
This Software Requirements Specification (SRS) defines the complete functional, architectural, database, API, and non-functional requirements for **`agentic-hybrid-rag`**—a local-first, production-grade **Agentic Hybrid Retrieval-Augmented Generation (RAG)** and knowledge management system.

The system is designed for **dual-use operation** by both **human users** and **AI agents**:
1. **Human Users** can author Markdown posts, upload local files (PDFs, Markdown, plain text/code/logs, images/photos) via `multer`, fetch web articles via URL, organize content with a **branched hierarchical category tree** and **multi-tags**, inspect exact line-numbered chunks, and ask questions in a chat interface backed by verifiable line-level citations.
2. **AI Agents** (both the built-in RAG/classification agents and external tool-calling agents) can autonomously rewrite and expand queries, execute hybrid vector + keyword retrieval, grade retrieval sufficiency with self-reflection loops, stream grounded answers with clickable line-number links, and automatically categorize and tag documents while respecting hierarchy constraints.

### 1.2 Scope & Core Simplification Flows

All core operations follow two primary end-to-end pipelines:

#### Flow 1 — Ingestion Pipeline
```text
[User Post / Multer File Upload / Web URL]
   │
   ▼
[1. Persist Raw Asset] ──► Local storage (./data/uploads/YYYY/MM/) or Post payload
   │
   ▼
[2. Pure Node.js Parser] ──► Convert PDF / HTML / Image / MD / TXT into normalized Markdown
   │
   ▼
[3. Save Document] ──► Persist `markdown_content` + metadata in SQLite (`documents`)
   │
   ▼
[4. Structure-Aware Chunking] ──► Split by AST/blocks with exact 1-based [start_line, end_line]
   │                                + contextual headers, strictly bounded by model max_tokens
   ▼
[5. Save Chunks] ──► Insert into `chunks` (SQLite triggers auto-sync `fts_chunks` FTS5 index)
   │
   ▼
[6. Generate Embeddings] ──► Call active embedding provider (Cloud or Local)
   │
   ▼
[7. Save Embeddings] ──► Store Float32Array vectors in `vec_chunks_m<id>` (`sqlite-vec`)
   │
   ▼
[8. Optional Agent Classification] ──► AI Agent assigns 1 Category (tree) + N Tags
```

#### Flow 2 — Agentic Retrieval Pipeline
```text
[User Question + Optional Category/Tag Scope Filters]
   │
   ▼
[1. Agent Query Rebuild] ──► LLM (`generateObject`) rewrites & expands into 2–3 sub-queries
   │
   ▼
[2. Generate Embeddings] ──► Embed each sub-query via active embedding model
   │
   ▼
[3. Hybrid Search + Metadata] ──► SQLite Recursive CTE (category branch) + Tag Filter
   │                                + Parallel `sqlite-vec` KNN & `FTS5` BM25
   │                                + Reciprocal Rank Fusion (RRF) + Optional Reranker
   │                                ──► Hydrate chunks with title, path, category, tags, [start_line..end_line]
   ▼
[4. Agent Evaluation (Grader)] ──► LLM (`generateObject`) evaluates if retrieved chunks answer question
   │
   ├──► [Insufficient & iterations < maxIterations] ──► Diagnose gap, refine sub-queries ──► Loop to Step 1
   │
   └──► [Sufficient OR guardrail reached] ──► Stream grounded answer via SSE (`streamText`)
                                               with clickable citations `[doc_title:start_line-end_line]`
```

### 1.3 Definitions & Acronyms
- **RAG:** Retrieval-Augmented Generation.
- **RRF:** Reciprocal Rank Fusion — rank-merging algorithm combining semantic vector ranks and lexical BM25 ranks.
- **FTS5:** SQLite Full-Text Search version 5 virtual table engine using BM25 ranking.
- **`sqlite-vec` (`vec0`):** Embedded SQLite vector similarity search extension supporting cosine/L2 distance.
- **SSE:** Server-Sent Events — unidirectional HTTP streaming protocol for real-time agent reasoning steps and token streaming.
- **Contextual Content:** Chunk text prepended with document, category, and section breadcrumb metadata used for embedding and FTS indexing without altering raw `start_line`/`end_line` mappings.

---

## 2. Technology Stack & Pure Node.js Mandate

### 2.1 Core Technology Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Runtime** | Node.js (v20+ LTS, ESM / TypeScript) | Unified backend runtime (zero Python runtime required) |
| **Web Framework** | Express.js | REST API, `multer` multipart ingestion, SSE streaming |
| **File Upload** | `multer` | Disk storage engine (`./data/uploads/YYYY/MM/`), size/MIME guards |
| **Database** | SQLite via `better-sqlite3` + `Knex.js` | Embedded transactional relational store + WAL concurrency |
| **Vector Search** | `sqlite-vec` (`>= 0.1.6`) | In-process KNN vector search with `IN` subquery pre-filtering |
| **Keyword Search** | SQLite `FTS5` (`porter unicode61`) | Exact-match, acronym, ID, and BM25 lexical search |
| **LLM Abstraction** | Vercel AI SDK (`ai`) + `zod` | Unified `streamText`, `generateObject`, `embed`, `embedMany` |
| **Local LLM Native** | `node-llama-cpp` + HTTP adapters | In-process GGUF execution (`llama.cpp`), Ollama, LM Studio |
| **Tokenization** | `js-tiktoken` + `@huggingface/transformers` | Exact token counting (`cl100k_base` & `AutoTokenizer`) |
| **Frontend** | React 19 + Vite + TypeScript + Tailwind CSS | SPA with SSE chat, line-highlighted viewer, tree/tag manager |
| **Client State / Data** | TanStack Query + Zustand | Server cache, optimistic updates, active provider/filter state |

### 2.2 Python-to-Node.js Replacement Matrix

All Python-dependent components from preliminary drafts **must** be replaced by pure Node.js, WebAssembly (WASM), or ONNX Runtime equivalents so the entire application runs in a single Node.js process with `npm install` and zero Python virtual environments.

| Legacy Python Component | Pure Node.js Replacement | Implementation Details |
| :--- | :--- | :--- |
| **Docling / Marker / MarkItDown** (Python subprocess for complex PDFs) | **`mupdf` (Node.js/WASM)** + **`pdf-to-img`** + **Vision LLM** + **`tesseract.js`** | • Tier 1: `pdfjs-dist` / `mupdf` spatial text-block extraction (reconstructs columns & tables from X/Y coordinates).<br>• Tier 2A: Render pages in Node.js (`mupdf` / `pdf-to-img` + `@napi-rs/canvas`) and transcribe via configured Vision LLM.<br>• Tier 2B (Offline): Render pages + `tesseract.js` OCR + layout heuristic Markdown generator. |
| **Python `sentence-transformers` / Cross-Encoder Rerankers** | **`@huggingface/transformers` (v3+)** | Runs local ONNX embedding models (`nomic-embed-text`, `bge-small-en-v1.5`) and local cross-encoder rerankers (`Xenova/ms-marco-MiniLM-L-6-v2` / `BAAI/bge-reranker-base`) natively in Node.js via `onnxruntime-node`. |
| **Python `langchain` text splitters / `tree-sitter`** | **`@langchain/textsplitters`** (JS) + **`web-tree-sitter`** (WASM) | Pure JS/WASM AST-level and structure-aware code/document chunking inside Node.js. |
| **Python `tiktoken` / HuggingFace `tokenizers`** | **`js-tiktoken`** + **`@huggingface/transformers` `AutoTokenizer`** | Exact BPE/SentencePiece token counting in Node.js without FFI to Python. |
| **Python `llama-cpp-python`** | **`node-llama-cpp`** or `llama-server` HTTP API | Direct GGUF model inference inside Node.js (`node-llama-cpp`) or via local OpenAI-compatible HTTP endpoint. |

---

## 3. System Architecture & Modular Structure

### 3.1 Directory & Module Layout

```text
agentic-hybrid-rag/
├── package.json                        # Root scripts & dependencies
├── data/                               # Git-ignored persistent local storage
│   ├── app.sqlite                      # SQLite database (relational + FTS5 + vec0)
│   └── uploads/                        # Multer raw files organized by YYYY/MM/
│
├── server/                             # Node.js + Express Backend (TypeScript / ESM)
│   ├── src/
│   │   ├── index.ts                    # Express bootstrap, Vite/static mount, graceful shutdown
│   │   ├── config/
│   │   │   └── env.ts                  # Zod-validated environment configuration
│   │   ├── db/
│   │   │   ├── knex.ts                 # Knex + better-sqlite3 + WAL + sqlite-vec loader
│   │   │   ├── vectorTableManager.ts   # Dynamic vec_chunks_m<id> table lifecycle
│   │   │   ├── migrations/             # Knex schema migrations
│   │   │   └── repositories/           # documentRepo, categoryRepo, tagRepo, chunkRepo, vectorRepo, chatRepo
│   │   ├── providers/                  # Factory pattern for AI models
│   │   │   ├── llm.factory.ts          # OpenAI, Anthropic, Gemini, Compatible, Ollama, LM Studio, llama.cpp
│   │   │   ├── embed.factory.ts        # Cloud + Ollama + LM Studio + local ONNX embeddings
│   │   │   ├── vision.factory.ts       # Multimodal page/image transcription adapter
│   │   │   └── rerank.provider.ts      # Cohere, Jina, local @huggingface/transformers cross-encoder
│   │   ├── ingestion/
│   │   │   ├── pipeline.ts             # Orchestrator: Save -> Parse -> Chunk -> Embed -> Store -> Auto-Classify
│   │   │   ├── queue.ts                # Background async job queue (ingestion & re-indexing)
│   │   │   ├── parsers/
│   │   │   │   ├── parser.factory.ts
│   │   │   │   ├── pdf.parser.ts       # Tier 1 (pdfjs-dist/mupdf) + Tier 2 (Vision LLM / tesseract.js)
│   │   │   │   ├── web.parser.ts       # Safe fetch + jsdom + @mozilla/readability + turndown
│   │   │   │   ├── image.parser.ts     # Vision LLM + tesseract.js OCR fallback
│   │   │   │   ├── markdown.parser.ts  # fs.readFile + gray-matter frontmatter extraction
│   │   │   │   └── text.parser.ts      # fs.readFile + language/log detection wrapper
│   │   │   └── chunkers/
│   │   │       ├── chunker.factory.ts
│   │   │       ├── markdown.chunker.ts # Line-indexed block parser + token-budget packer
│   │   │       ├── code.chunker.ts     # web-tree-sitter / @langchain/textsplitters with line tracking
│   │   │       └── tokenizer.ts        # js-tiktoken & AutoTokenizer wrapper
│   │   ├── agent/
│   │   │   ├── rag.agent.ts            # State machine: Rewrite -> Search -> Rerank -> Grade -> Stream
│   │   │   ├── query.rewriter.ts       # Multi-query expansion (2-3 complementary sub-queries)
│   │   │   ├── hybrid.search.ts        # Recursive CTE + Tag filter + sqlite-vec + FTS5 + RRF
│   │   │   ├── result.grader.ts        # Self-reflective sufficiency evaluator
│   │   │   ├── classifier.agent.ts     # AI auto-categorization (branch-safe) & multi-tagging
│   │   │   └── tools.registry.ts       # Agent-callable tool definitions (human & AI parity)
│   │   ├── api/
│   │   │   ├── routes/
│   │   │   │   ├── documents.routes.ts # Upload (multer), URL ingest, posts CRUD, line viewer
│   │   │   │   ├── taxonomy.routes.ts  # Hierarchical categories & multi-tags CRUD
│   │   │   │   ├── chat.routes.ts      # SSE streaming chat & conversation history
│   │   │   │   ├── agent.routes.ts     # Auto-classify triggers & programmatic agent tool APIs
│   │   │   │   └── settings.routes.ts  # Providers, keys, active models, re-indexing status
│   │   │   └── middlewares/
│   │   │       ├── upload.middleware.ts# Multer diskStorage, MIME/size validation
│   │   │       └── error.middleware.ts # Normalized JSON error responses
│   │   └── utils/                      # SSRF guard, logger, line-number helpers, RRF math
│
└── client/                             # React SPA (Vite + TypeScript + Tailwind CSS)
    └── src/
        ├── api/                        # Typed REST & SSE EventSource/fetch stream hooks
        ├── components/
        │   ├── ui/                     # Accessible base primitives
        │   ├── chat/                   # Streaming chat, agent state timeline, citation chips
        │   ├── documents/              # Upload dropzone, URL modal, Markdown post editor, chunk inspector
        │   ├── taxonomy/               # Branched category tree browser/editor, multi-tag selector
        │   └── viewer/                 # Line-numbered Markdown/source viewer with scroll-to-highlight
        ├── pages/
        │   ├── ChatPage.tsx
        │   ├── KnowledgeBasePage.tsx
        │   ├── PostEditorPage.tsx
        │   └── SettingsPage.tsx
        ├── store/                      # Zustand client store (filters, UI panels, active session)
        └── App.tsx
```

### 3.2 SQLite Connection Initialization

Knex **must** configure `better-sqlite3` with WAL mode, foreign-key enforcement, and `sqlite-vec` extension loading inside `pool.afterCreate` so concurrent SSE reads never block background ingestion writes:

```ts
import Knex from 'knex';
import * as sqliteVec from 'sqlite-vec';

export const db = Knex({
  client: 'better-sqlite3',
  connection: { filename: './data/app.sqlite' },
  useNullAsDefault: true,
  pool: {
    afterCreate: (conn: any, done: (err: Error | null, conn: any) => void) => {
      conn.pragma('journal_mode = WAL');
      conn.pragma('synchronous = NORMAL');
      conn.pragma('foreign_keys = ON');
      sqliteVec.load(conn);
      done(null, conn);
    },
  },
});
```

---

## 4. Functional Requirements

### FR-1: Data Sources, Posts & Local Ingestion (`multer`)

#### FR-1.1 User-Authored Posts
- Users can create, edit, preview, and delete **Markdown posts** directly in the UI or via API.
- Posts are stored in `documents` with `source_type = 'post'`, `file_path` set to a virtual URI (`post://<slug-or-id>`) or persisted `.md` snapshot under `./data/uploads/posts/`.
- Updating a post's content automatically triggers re-chunking, FTS5 sync, and re-embedding in a single atomic replacement workflow.

#### FR-1.2 Local File Uploads via `multer`
- Multipart uploads (`POST /api/documents/upload`) **must** use `multer.diskStorage` storing raw files under `./data/uploads/YYYY/MM/<uuid>-<sanitized_filename>`.
- Supported file extensions & MIME types:
  - PDF: `.pdf` (`application/pdf`)
  - Markdown: `.md`, `.markdown` (`text/markdown`, `text/plain`)
  - Plain Text / Code / Logs: `.txt`, `.log`, `.csv`, `.json`, `.ts`, `.tsx`, `.js`, `.jsx`, `.css`, `.sql`, `.yaml`, `.yml`
  - Images / Photos: `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`
  - HTML Files: `.html`, `.htm` (`text/html`)
- Maximum configurable file size (default: 50 MB per file, up to 10 files per batch).
- Compute a SHA-256 checksum on upload to detect exact duplicates and optionally warn or skip re-ingestion.

#### FR-1.3 Web HTML Fetching & Parsing (`URL Ingestion`)
- Users or AI agents can submit one or more HTTP/HTTPS URLs (`POST /api/documents/url`).
- **SSRF Guard:** Reject non-HTTP(S) schemes, localhost, loopback (`127.0.0.0/8`, `::1`), and private/link-local IP ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`) before fetching. Enforce request timeout (default 15s) and response size cap (default 10 MB).
- **Parsing Pipeline:**
  1. Parse raw HTML with `jsdom`.
  2. Extract main article body, title, byline, and excerpt using `@mozilla/readability` (stripping navigation, ads, scripts, and footers).
  3. Convert clean HTML to GitHub-Flavored Markdown using `turndown` + `turndown-plugin-gfm` (preserving tables, fenced code blocks, and headings).
  4. Save source URL in `documents.source_url` and `source_type = 'html'`.

#### FR-1.4 Pure Node.js PDF Parsing (Multi-Tier, Zero Python)
Users can select a PDF parsing strategy per upload or globally in Settings:
- **Tier 1 — Fast Spatial Text Extraction (Default for digital PDFs):**
  - Uses `pdfjs-dist` (or `mupdf` WASM) in Node.js to extract text items alongside `(x, y, fontSize, fontName)` coordinates.
  - Reconstructs reading order across multi-column layouts, detects headings via font-size ratios, and reconstructs aligned Markdown tables from column/row coordinate clustering.
  - If extracted text density per page falls below a configurable threshold (e.g., `< 50` meaningful characters/page, indicating a scanned PDF), automatically escalate to Tier 2.
- **Tier 2A — Vision LLM Page Transcription (Complex Tables / Multi-Column / Scans):**
  - Renders each PDF page to a PNG image buffer in Node.js using `pdf-to-img` or `mupdf` (`page.toPixmap().asPNG()`).
  - Sends pages (batched/concurrency-limited) to the configured **Vision-capable LLM** (e.g., Gemini Flash, GPT-4o-mini, Claude Sonnet/Haiku, or local Ollama/LM Studio/llama.cpp Vision model like `qwen2.5-vl` / `llava`) with prompt: *"Transcribe this page into clean, exact GitHub-Flavored Markdown. Preserve all headings, tables, lists, formulas, and describe diagrams concisely in blockquotes."*
- **Tier 2B — Fully Offline Node.js OCR (No Cloud / No Vision LLM / No Python):**
  - Renders pages to PNG buffers via `mupdf` / `pdfjs-dist` + `@napi-rs/canvas`, runs `tesseract.js` (WASM OCR worker pool in Node.js), and structures output into Markdown paragraphs and tables.

#### FR-1.5 Image / Photo Parsing
- **Primary:** Pass image buffer to the configured Vision-capable LLM to extract embedded text (OCR), transcribe tables/screenshots, and summarize visual diagrams/charts into structured Markdown.
- **Offline Fallback:** If no Vision LLM is configured, run `tesseract.js` in Node.js to extract OCR text wrapped with image metadata.

#### FR-1.6 Markdown & Plain Text / Code Parsing
- **Markdown (`.md`):** Read UTF-8 content via `fs/promises`, parse YAML frontmatter via `gray-matter`. Map frontmatter `title`, `category`, and `tags` as default metadata (if not overridden by user/agent), and store the clean Markdown body (or preserve line offsets cleanly).
- **Plain Text / Code / Logs:** Read via `fs/promises`; normalize `\r\n` to `\n`. For source code files, wrap or tag with language metadata so code chunking applies syntax boundaries while preserving exact line numbers in `markdown_content`.

#### FR-1.7 Normalized Line-Number Guarantee
- Before chunking, `documents.markdown_content` **must** be normalized to LF (`\n`) line endings.
- All chunk `start_line` and `end_line` values are **1-based inclusive line indices** referencing `documents.markdown_content.split('\n')`.

---

### FR-2: Structure-Aware Chunking & Token Enforcement

#### FR-2.1 Two-Pass Chunking Architecture
1. **Pass 1 — Structural Block Parsing (Line-Indexed):**
   - Walk `markdown_content` line-by-line (never destructive regex splitting) to produce atomic structural blocks tagged with `[startLine, endLine]` and the active heading breadcrumb stack (`H1 > H2 > H3`):
     - **ATX Headings (`#`..`######`):** Updates breadcrumb stack and flushes prior section chunk to prevent topic bleed.
     - **Fenced Code Blocks (` ``` ` / `~~~`):** Kept atomic unless exceeding `availableTokens`.
     - **Markdown Tables:** Kept atomic; if a giant table exceeds `availableTokens`, split by row while **repeating the header + separator rows** in every sub-chunk.
     - **Code Files:** Use `web-tree-sitter` (WASM) or `@langchain/textsplitters` language-aware splitters while mapping byte/character offsets back to exact 1-based line numbers.
     - **Paragraphs / Lists / Blockquotes:** Split on blank lines, falling back to `Intl.Segmenter` sentence boundaries (native Node.js) if a single paragraph exceeds token budget.
2. **Pass 2 — Token-Enforced Packing & Overlap:**
   - Use `js-tiktoken` (`cl100k_base`) for OpenAI/general models, or `@huggingface/transformers` `AutoTokenizer` when using local HuggingFace/ONNX embedding models.
   - Compute `effectiveMaxTokens = activeEmbeddingModel.max_tokens - safetyBuffer` (default `safetyBuffer = 64` to account for `[Document | Category | Section]` contextual header + BOS/EOS tokens).
   - Apply configurable `overlapTokens` (default `10–15%` of `max_tokens`, capped at `64–128` tokens) within the same heading section.
   - Guarantee `countTokens(chunk.contextualContent) <= activeEmbeddingModel.max_tokens` for every chunk.

#### FR-2.2 Contextual Enrichment
- Store two text representations per chunk:
  - `chunks.content`: Exact raw Markdown lines (`start_line..end_line`), used for display and citation verification.
  - `chunks.contextual_content`: `[Document: <title> | Category: <branch_path> | Section: <H1 > H2>]\n<content>`, used for generating vector embeddings and FTS5 indexing.

---

### FR-3: Branched Hierarchical Categories & Multi-Tags

#### FR-3.1 Hierarchical Category Tree
- Categories form a multi-root forest / tree using an adjacency list (`id`, `name`, `parent_id`).
- Each document or post is assigned **at most one category** (`documents.category_id`, nullable).
- **Mandatory Integrity Rules:**
  1. **No Cycles:** A category cannot be its own parent, nor can it be moved beneath any of its own descendants (verified via Recursive CTE).
  2. **No Duplicate Names Within Any Branch:** A category name **cannot be repeated anywhere within its own ancestor-descendant branch** (case-insensitive check across all ancestors and all descendants of the target parent). Different independent branches (e.g., `Engineering > Testing` and `QA > Testing`) are permitted, while `Engineering > Testing > Testing` or `Engineering > Backend > Engineering` is strictly rejected with HTTP `409 Conflict`.
  3. **Sibling Uniqueness:** No two categories sharing the same `parent_id` (including root `parent_id IS NULL`) may share the same case-insensitive name.
- Deleting a category defaults to safe handling: either reassigning children/documents to `parent_id` or `NULL` (configurable via query parameter `?strategy=reparent|unassign`).

#### FR-3.2 Multi-Tag Taxonomy
- Tags are flat, globally unique (case-insensitive normalized) labels stored in `tags` and linked via `document_tags(document_id, tag_id)`.
- A document or post may have **0 to N tags**.
- Search & UI filtering supports both:
  - `matchAllTags = false` (**ANY** selected tag — OR logic)
  - `matchAllTags = true` (**ALL** selected tags — AND logic via `HAVING COUNT(DISTINCT tag_id) = N`)

---

### FR-4: Multi-Provider AI Abstraction & Dynamic Embedding Spaces

#### FR-4.1 Supported LLM Providers (Chat, Query Rewriter, Grader, Classifier, Vision)
Implemented via a unified `LLMFactory` built on Vercel AI SDK (`ai`):

| Provider ID | Adapter / Transport | Capabilities | Configuration Fields |
| :--- | :--- | :--- | :--- |
| `openai` | `@ai-sdk/openai` | Chat, Structured Object, Vision, Embed | `apiKey`, `model`, `baseUrl?` |
| `anthropic` | `@ai-sdk/anthropic` | Chat, Structured Object, Vision | `apiKey`, `model` |
| `gemini` | `@ai-sdk/google` | Chat, Structured Object, Vision, Embed | `apiKey`, `model` |
| `openai-compatible` | `@ai-sdk/openai-compatible` | Chat, Structured Object, Vision?, Embed? | `baseUrl`, `apiKey?`, `model`, `headers?` |
| `anthropic-compatible` | `@ai-sdk/anthropic` (custom `baseURL`) | Chat, Structured Object, Vision? | `baseUrl`, `apiKey`, `model`, `headers?` |
| `ollama` | `ollama-ai-provider` / OpenAI-compat `/v1` | Chat, Structured Object, Vision (`llava`/`qwen2.5-vl`), Embed (`nomic-embed-text`) | `baseUrl` (default `http://localhost:11434`), `model` |
| `lm-studio` | `@ai-sdk/openai-compatible` | Chat, Structured Object, Vision, Embed | `baseUrl` (default `http://localhost:1234/v1`), `model` |
| `llama-cpp` | **Mode A:** `llama-server` (`@ai-sdk/openai-compatible`)<br>**Mode B:** Native `node-llama-cpp` custom LanguageModelV1 adapter | Local GGUF Chat, Grammar-constrained JSON (`generateObject`), Embed | `mode` (`http` \| `native`), `baseUrl` or `ggufPath`, `contextSize`, `gpuLayers` |

- Users can independently assign providers/models to **roles**:
  1. **Agent / Chat LLM** (e.g., Claude 3.5 Sonnet, Gemini 2.5 Pro, GPT-4o, or local Qwen2.5 via Ollama/LM Studio/llama.cpp)
  2. **Fast Utility LLM (Optional)** — for query rewriting, grading, and auto-tagging to reduce latency/cost (falls back to Agent LLM if unset)
  3. **Vision Parser LLM (Optional)** — for Tier 2A PDFs & Images
  4. **Embedding Model** — Cloud (`openai`, `gemini`, `openai-compatible`), Local Server (`ollama`, `lm-studio`, `llama-cpp`), or In-Process Node.js ONNX (`@huggingface/transformers`)
  5. **Cross-Encoder Reranker (Optional)** — Disabled, `cohere`, `jina`, or `local-onnx` (`@huggingface/transformers`)

#### FR-4.2 Dynamic Embedding Dimensions (`vec_chunks_m<id>`)
Because `sqlite-vec` (`vec0`) requires fixed vector dimensions at table creation and vectors from different models reside in incompatible vector spaces:
- Maintain an `embedding_models` registry table (`id`, `provider`, `model_name`, `dimensions`, `max_tokens`, `table_name`, `is_active`).
- When a user activates a new embedding model:
  1. Probe `dimensions` (via registry lookup or 1-word test embedding).
  2. Atomically create `vec_chunks_m<id>` (`CREATE VIRTUAL TABLE vec_chunks_m<id> USING vec0(chunk_id INTEGER PRIMARY KEY, embedding float[<dim>] distance_metric=cosine)`).
  3. Mark `is_active = true`.
- **Zero-Reparse Background Re-Indexing:** Because `chunks.contextual_content` is already persisted in SQLite, switching embedding models triggers a background job that batches chunks missing from the active `vec_chunks_m<id>` table (`LIMIT 50`) and embeds them without re-parsing raw files.
- **Graceful FTS5 Continuity:** While background re-indexing is in progress, `FULL OUTER JOIN` in Hybrid Search ensures 100% of documents remain searchable via FTS5 immediately.

---

### FR-5: Hybrid Search Engine (`sqlite-vec` + `FTS5` + RRF)

1. **Metadata-First Pre-Filtering:**
   - Resolve `categoryId` + all descendant category IDs using `WITH RECURSIVE category_tree`.
   - Intersect with `document_tags` filters (`ANY` or `ALL`).
   - Produce `allowed_chunks` CTE before running vector/lexical scans.
2. **Parallel Retrieval:**
   - **Vector Branch (`vec_matches`):** Query active `vec_chunks_m<id>` using `embedding MATCH ? AND k = ? AND chunk_id IN (SELECT id FROM allowed_chunks)` ranked by cosine `distance ASC`.
   - **Lexical Branch (`fts_matches`):** Sanitize query text (strip FTS5 operators, tokenize Unicode words, join with `"token"* OR ...`) and query `fts_chunks` ranked by `bm25(fts_chunks) ASC`.
3. **Reciprocal Rank Fusion (RRF):**
   - Combine branches via `FULL OUTER JOIN`:
     $$\text{Score}_{\text{RRF}}(c) = \frac{1}{k + \text{rank}_{\text{vec}}(c)} + \frac{1}{k + \text{rank}_{\text{fts}}(c)}, \quad k = 60$$
4. **Optional Cross-Encoder Reranking:**
   - When enabled, pass top 15–20 RRF candidates through the configured reranker (`cohere`, `jina`, or local `@huggingface/transformers` cross-encoder) scoring `(queryText, chunk.content)` pairs, and retain the top `N` (default `8`) chunks.

---

### FR-6: Agentic RAG State Machine & SSE Streaming

#### FR-6.1 State Machine Transitions
1. **`INIT`**: Load conversation history (last `K` turns), active category/tag filters, and guardrail config (`maxIterations` default `3`, `topK` default `8`).
2. **`REWRITE_QUERY`**: Call `generateObject` with Zod schema `{ reasoning: string, subQueries: string[] }` (2–3 complementary queries: conceptual + exact keyword/entity queries). Incorporate grader feedback on retry iterations (`iteration > 1`).
3. **`DEDUPLICATE_QUERIES`**: Filter out sub-queries already executed in prior iterations of the same turn. If 0 novel queries remain, exit loop and proceed to `STREAM_ANSWER`.
4. **`EMBED_AND_SEARCH`**: Generate embeddings for all sub-queries in parallel -> run `hybridSearch` for each -> merge results across sub-queries keeping the **maximum RRF score** (or reranker score) per `chunk_id`.
   - Track `seenChunkIds`. If an iteration yields **zero newly discovered chunks**, exit loop early (`early_exit_no_new_evidence`).
5. **`OPTIONAL_RERANK`**: If enabled, rerank merged candidate pool against the original user question.
6. **`GRADE_RESULTS` (Self-Reflection):** Call `generateObject` with Zod schema:
   ```ts
   z.object({
     isSufficient: z.boolean(),
     confidence: z.number().min(0).max(1),
     relevantChunkIds: z.array(z.number()),
     missingInformation: z.string().nullable(),
     refinedSearchHint: z.string().nullable(),
   })
   ```
   - If `isSufficient === true` OR `iteration >= maxIterations`: proceed to `STREAM_ANSWER` using the accumulated relevant chunks.
   - If `isSufficient === false` AND `iteration < maxIterations`: increment `iteration`, append `missingInformation` & `refinedSearchHint` to agent context, and loop back to `REWRITE_QUERY`.
7. **`STREAM_ANSWER`**: Call `streamText` with formatted evidence blocks:
   ```text
   [Source: doc_id=12 | Title: architecture.md | Category: Engineering > DB | Lines: 42-68]
   <chunk.content>
   ```
   - System prompt enforces strict grounding: *"Answer using only the provided sources. Cite every factual claim inline using `[<document_title>:<start_line>-<end_line>]` (e.g., `[architecture.md:42-68]`). If the retrieved sources do not contain enough evidence after search retries, explicitly state what is missing."*

#### FR-6.2 Guardrails
- `maxIterations` hard-capped at `1..3` (configurable in Settings, max allowed `5`).
- Per-step timeout & `AbortController` linked to client SSE disconnect (`req.on('close')`) to immediately halt LLM/embedding calls when a user cancels.

---

### FR-7: Dual-Use Capabilities (Human + AI Agent)

#### FR-7.1 AI Agent Auto-Categorization & Auto-Tagging
- Triggered automatically during ingestion (if user enables *"Auto-categorize & tag on ingest"*) or manually on any document/post via UI button or `POST /api/agent/classify/:documentId`.
- **Agent Workflow:**
  1. Fetch the full current `categories` tree (rendered as indented paths like `Engineering > Backend > SQLite`) and existing `tags` list.
  2. Sample the document's title, frontmatter, and representative chunks (intro + key headings/body).
  3. Invoke `generateObject` with Zod schema:
     ```ts
     z.object({
       selectedCategoryId: z.number().nullable(),
       proposedNewCategory: z.object({
         name: z.string(),
         parentId: z.number().nullable(),
       }).nullable(),
       existingTagNames: z.array(z.string()),
       newTagNames: z.array(z.string()),
       rationale: z.string(),
     })
     ```
  4. Validate proposed category against FR-3.1 branch-uniqueness and acyclicity rules before persisting.
  5. Support two modes in Settings: **Auto-Apply** (saves immediately and logs audit rationale) or **Suggest Only** (stores suggestion for 1-click human approval).

#### FR-7.2 Programmatic AI Agent Tool Interface
To ensure the system can be operated seamlessly by both humans and external/internal AI agents, expose deterministic tool endpoints (`/api/agent/tools/*`) mirroring every UI action:
- `search_knowledge_base`: Executes hybrid search (with optional category branch + tag filters) and returns hydrated chunks + exact line numbers.
- `read_document_lines`: Reads `documents.markdown_content` for a specific `document_id` and `[start_line, end_line]` range.
- `create_or_update_post`: Creates or updates a Markdown post and triggers ingestion.
- `list_categories_and_tags`: Returns the full category tree and tag vocabulary.
- `assign_document_taxonomy`: Sets `category_id` and `tag_ids` on a document with branch validation.

---

### FR-8: Frontend User Interface (React SPA)

1. **Chat & Agent Reasoning View (`ChatPage`):**
   - Sidebar with conversation history + **Scope Filter Panel** (select Category branch checkbox/tree + Multi-Tag chips + `ANY`/`ALL` toggle).
   - Live collapsible **Agent Trace Timeline** rendered from SSE events (`Rewriting query...` -> `Sub-queries: [...]` -> `Retrieved 12 chunks` -> `Grader: Insufficient, refining...` -> `Streaming answer`).
   - Rich Markdown answer rendering where inline citations `[Title:42-68]` render as interactive citation badges. Clicking any badge opens the **Split-Pane Source Viewer** (or modal drawer) scrolled and highlighted directly to lines `42..68`.
2. **Source Viewer (`SourceLineViewer`):**
   - Renders `documents.markdown_content` line-by-line with a sticky 1-based line-number gutter, syntax/Markdown formatting, highlighted target line range, chunk boundary overlay toggle, and document metadata (category breadcrumb, tags, source URL/file path).
3. **Knowledge Base & Post Editor (`KnowledgeBasePage`, `PostEditorPage`):**
   - Drag-and-drop `multer` file uploader (with per-file PDF Tier selection: `Auto`, `Text`, `Vision LLM`, `Offline OCR`), URL ingestion input, and full-screen Markdown Post Editor with live preview.
   - Left tree panel for **Branched Hierarchical Categories** (create, rename, drag/move with real-time branch-uniqueness error feedback) and **Tag Cloud / Manager**.
   - Document table/cards showing ingestion status badge (`indexing`, `ready`, `failed`), chunk count, embedding coverage, and a **"Run AI Categorize & Tag"** action button.
4. **Settings (`SettingsPage`):**
   - Configure LLM Providers (OpenAI, Anthropic, Gemini, OpenAI-compatible, Anthropic-compatible, Ollama, LM Studio, llama.cpp), API keys, base URLs, and **"Test Connection"** button.
   - Configure Embedding Model (with automatic dimension detection & live background re-index progress bar), Vision Model, Cross-Encoder Reranker, chunk overlap, and Agent loop `maxIterations`.

---

## 5. Database Design & SQLite Schema

### 5.1 Relational & Virtual Tables (Knex Migrations)

1. **`categories`**: `id` (PK), `name` (TEXT NOT NULL), `parent_id` (FK -> `categories.id`, `ON DELETE SET NULL`), `created_at`.
2. **`tags`**: `id` (PK), `name` (TEXT NOT NULL UNIQUE), `created_at`.
3. **`documents`**: `id` (PK), `title` (TEXT NOT NULL), `source_type` (`'post' | 'pdf' | 'html' | 'image' | 'md' | 'txt' | 'code'`), `file_path` (TEXT NULLABLE), `source_url` (TEXT NULLABLE), `mime_type` (TEXT NULLABLE), `sha256` (TEXT NULLABLE, indexed), `markdown_content` (TEXT NOT NULL), `frontmatter_json` (TEXT NULLABLE), `category_id` (FK -> `categories.id`, `ON DELETE SET NULL`), `status` (`'pending' | 'processing' | 'ready' | 'failed'`), `error_message` (TEXT NULLABLE), `ai_classification_json` (TEXT NULLABLE), `created_at`, `updated_at`.
4. **`document_tags`**: `document_id` (FK CASCADE), `tag_id` (FK CASCADE), `assigned_by` (`'human' | 'agent'`), PK `(document_id, tag_id)`.
5. **`chunks`**: `id` (PK — maps 1:1 to `rowid` in FTS5 & `chunk_id` in `vec0`), `document_id` (FK CASCADE), `chunk_index` (INTEGER), `heading_path` (TEXT), `content` (TEXT NOT NULL), `contextual_content` (TEXT NOT NULL), `start_line` (INTEGER NOT NULL), `end_line` (INTEGER NOT NULL), `token_count` (INTEGER NOT NULL).
6. **`fts_chunks`** (Virtual FTS5): External content table (`content='chunks'`, `content_rowid='id'`, `tokenize='porter unicode61'`) kept synchronized automatically via `AFTER INSERT`, `AFTER DELETE`, and `AFTER UPDATE` SQLite triggers on `chunks`.
7. **`embedding_models`**: `id` (PK), `provider` (TEXT), `model_name` (TEXT), `dimensions` (INTEGER), `max_tokens` (INTEGER), `table_name` (TEXT UNIQUE, e.g. `vec_chunks_m1`), `is_active` (BOOLEAN), `UNIQUE(provider, model_name)`.
8. **`vec_chunks_m<id>`** (Dynamic `vec0` Virtual Tables):
   ```sql
   CREATE VIRTUAL TABLE IF NOT EXISTS vec_chunks_m1 USING vec0(
     chunk_id INTEGER PRIMARY KEY,
     embedding float[768] distance_metric=cosine
   );
   ```
9. **`settings`**: `key` (TEXT PK), `value_json` (TEXT NOT NULL), `updated_at`.
10. **`conversations` & `messages`**: `conversations(id, title, filter_category_id, filter_tag_ids_json, created_at, updated_at)`; `messages(id, conversation_id FK CASCADE, role, content, citations_json, agent_trace_json, created_at)`.
11. **`ingestion_jobs`**: Tracks async parsing/embedding/re-indexing progress (`id`, `job_type`, `target_id`, `status`, `progress_pct`, `detail`, `created_at`, `updated_at`).

### 5.2 Key Data Integrity & Search Queries

- **Category Branch Uniqueness Check:** Before inserting or moving a category `name` under `parentId`:
  1. Walk **upward** from `parentId` using `WITH RECURSIVE ancestors` to verify `name` does not match any ancestor (and if moving an existing category `catId`, verify `catId` does not appear in `ancestors` — preventing cycles).
  2. Walk **downward** from `catId` (when renaming/moving) using `WITH RECURSIVE descendants` to verify `name` does not match any descendant.
  3. Check siblings sharing `parent_id`.
- **Atomic Document Deletion:** Wrap in a transaction: fetch all `table_name` from `embedding_models`, run `DELETE FROM ${table_name} WHERE chunk_id IN (SELECT id FROM chunks WHERE document_id = ?)`, then delete the row from `documents` (which cascades to `chunks`, `document_tags`, and triggers `fts_chunks` cleanup), and remove the raw file from `./data/uploads/`.

---

## 6. API & SSE Contract Specification

### 6.1 Documents, Posts & Uploads
- `GET /api/documents` — Paginated list with filters (`categoryId` recursive, `tagIds[]`, `matchAllTags`, `sourceType`, `status`, `q`).
- `GET /api/documents/:id` — Full document metadata, category breadcrumb, tags, and chunk summary.
- `GET /api/documents/:id/lines?start=40&end=70` — Returns slice (or full `markdown_content` with line count) for the Source Viewer.
- `POST /api/documents/upload` — `multipart/form-data` (`files[]`, `categoryId?`, `tagIds[]?`, `pdfTier?`, `autoClassify?`).
- `POST /api/documents/url` — `{ url, title?, categoryId?, tagIds[]?, autoClassify? }`.
- `POST /api/posts` / `PUT /api/posts/:id` — `{ title, markdownContent, categoryId?, tagIds[]?, autoClassify? }`.
- `DELETE /api/documents/:id` — Deletes document, chunks, FTS entries, all `vec_chunks_m*` vectors, and local file.

### 6.2 Categories & Tags
- `GET /api/categories/tree` — Returns nested tree with document counts.
- `POST /api/categories` — `{ name, parentId? }` (enforces branch uniqueness).
- `PATCH /api/categories/:id` — `{ name?, parentId? }` (enforces acyclicity & branch uniqueness).
- `DELETE /api/categories/:id?strategy=reparent|unassign`
- `GET /api/tags` / `POST /api/tags` / `DELETE /api/tags/:id`
- `PUT /api/documents/:id/taxonomy` — `{ categoryId, tagIds[] }`

### 6.3 Chat & Agentic RAG SSE Endpoint
- `POST /api/chat` — Body: `{ conversationId?, message, filters?: { categoryId?: number, tagIds?: number[], matchAllTags?: boolean }, options?: { useRerank?: boolean, maxIterations?: number } }`.
- **Response (`Content-Type: text/event-stream`):**
  - `event: status` — `{ step: 'rewriting' | 'searching' | 'reranking' | 'grading' | 'streaming', iteration: number, message: string }`
  - `event: subqueries` — `{ iteration: number, queries: string[] }`
  - `event: search_results` — `{ iteration: number, count: number, newChunks: number }`
  - `event: grade` — `{ iteration: number, isSufficient: boolean, confidence: number, missingInformation?: string }`
  - `event: token` — `{ text: string }`
  - `event: citations` — `{ citations: Array<{ documentId: number, title: string, categoryPath: string, startLine: number, endLine: number, snippet: string, score: number }> }`
  - `event: done` — `{ conversationId: number, messageId: number, iterationsUsed: number }`
  - `event: error` — `{ code: string, message: string }`

### 6.4 AI Agent Classification & Tool Endpoints
- `POST /api/agent/classify/:documentId` — Runs `classifier.agent.ts` to suggest or apply category + tags.
- `POST /api/agent/tools/search` — Direct JSON hybrid search endpoint for agent callers.
- `GET /api/agent/tools/schema` — Returns JSON Schema / OpenAPI tool definitions for external AI agents.

### 6.5 Settings & Re-Indexing
- `GET /api/settings` / `PUT /api/settings` — Read/update provider configs (masking stored API keys on `GET`).
- `POST /api/settings/test-provider` — Verifies connectivity & model availability for LLM/Embed/Vision/Reranker.
- `POST /api/embeddings/reindex` — Triggers/resumes background embedding migration into active `vec_chunks_m<id>`.
- `GET /api/embeddings/status` — Returns `{ activeModel, totalChunks, indexedChunks, pendingChunks, isRunning }`.

---

## 7. Non-Functional Requirements

### 7.1 Performance & Concurrency
- **Local Search Latency:** Hybrid search (`sqlite-vec` + `FTS5` + RRF) over 50,000 chunks shall complete in **< 50 ms** on local SSD hardware.
- **Non-Blocking Ingestion:** Background parsing and embedding jobs must yield between batches and run under SQLite WAL mode so chat SSE streams remain responsive.

### 7.2 Security & Privacy
- **Local-First Data Ownership:** Uploaded files, SQLite database, and chat logs stay strictly on the local filesystem unless the user explicitly configures a cloud LLM/embedding provider.
- **Path Traversal & File Safety:** Sanitize all filenames; resolve upload paths strictly within `path.resolve('./data/uploads')`; serve raw files with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.
- **SSRF Prevention:** Validate DNS resolution of URLs before fetching to block private network access.
- **Secret Handling:** API keys entered in Settings are stored locally in SQLite (optionally encrypted at rest with a server-side `APP_SECRET` key via AES-256-GCM) and never returned in plaintext in `GET` responses or exposed to client logs.

### 7.3 Reliability & Maintainability
- **Transactional Consistency:** Document chunks + FTS triggers + vector insertions execute atomically per document; failed ingestion jobs record actionable error messages and preserve the raw file for one-click retry.
- **Pluggable Extensibility:** Adding a new LLM provider, parser, or chunker requires implementing a single adapter module and registering it in the corresponding factory without modifying pipeline or agent core logic.

---

## 8. Acceptance Criteria

1. **Zero Python Dependency:** Fresh setup succeeds with Node.js + `npm install` alone; PDF Tier 1, PDF Tier 2 (Vision LLM & `tesseract.js`), image OCR, local ONNX embeddings/reranking, and `node-llama-cpp` run without Python installed.
2. **Multer Upload & Post Parity:** Users can both upload files (`.pdf`, `.md`, `.txt`, `.png/.jpg`, `.html`) via `multer` and author Markdown posts, and both produce identical line-indexed chunks and embeddings.
3. **Taxonomy Integrity:** Attempting to create or move a category with a name that already exists in its ancestor or descendant branch fails with a clear validation error; filtering by a parent category returns chunks from all nested subcategories.
4. **Dynamic Embedding Switch:** Switching from a 768d local model (e.g., Ollama `nomic-embed-text`) to a 1536d cloud model (e.g., OpenAI `text-embedding-3-small`) creates a new `vec_chunks_m<id>` table without errors, keeps FTS5 search working immediately, and backfills vectors in the background without re-parsing files.
5. **Agentic Loop & Line Citations:** Asking a multi-hop or ambiguous question triggers visible SSE query-rewriting and grading steps (capped by `maxIterations`), streams an answer with inline `[Title:start-end]` citations, and clicking any citation scrolls to and highlights the exact matching lines in the Source Viewer.
6. **Agent Auto-Classification:** Triggering AI categorization/tagging assigns 1 valid category in the tree and relevant tags to a document without violating branch uniqueness.
