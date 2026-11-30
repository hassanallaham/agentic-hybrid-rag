# Agentic Hybrid RAG (Pure Node.js)

A full-stack, pure Node.js **Agentic Hybrid Retrieval-Augmented Generation (RAG)** workspace built for both **human researchers** and **AI agents**.

Write Markdown posts, upload local files with `multer` (PDF, Markdown, plain text/code, images), or ingest web articles from URLs—organize everything in a **branched hierarchical category tree** and **multi-tag taxonomy**—and ask grounded questions answered via an iterative **rewrite → hybrid vector/BM25 search → self-reflective grader → SSE streaming** loop with clickable `[Title:start-end]` **line-number citations**.

---

## Key Capabilities

- **100% Pure Node.js Stack**: No Python runtime, sidecar servers, or `pip` dependencies.
- **SQLite Hybrid Search (`sqlite-vec` + `FTS5` + SQL RRF)**: Combines dense cosine vector similarity (`vec0`) with SQLite FTS5 BM25 keyword search using SQL Reciprocal Rank Fusion (`k = 60`).
- **Dynamic Embedding Spaces**: Every embedding model/dimension gets its own isolated `sqlite-vec` virtual table (`vec_chunks_m<id>`). Switching embedding models never fails with vector dimension mismatches and never requires re-parsing source files.
- **Multi-Provider LLM & Embedding Support**:
  - **Built-in Fake Providers** (`fake` LLM + `fake-embed-384` deterministic embeddings) for zero-cost, offline development and automated testing.
  - **Cloud Providers**: OpenAI (`openai`), Anthropic (`anthropic`), Google Gemini (`google`).
  - **Custom & Local Providers**: OpenAI-Compatible (`openai-compatible`), Anthropic-Compatible (`anthropic-compatible`), Ollama (`ollama`), LM Studio (`lm-studio`), and `llama.cpp` server (`llama-cpp`).
  - **Optional Role Overrides**: Separate primary reasoning LLM, fast utility LLM (query rewriting, grading, auto-tagging), and multimodal Vision LLM.
- **Branched Hierarchical Categories & Multi-Tags**:
  - Each post or file belongs to **at most one category** (`documents.category_id`) and **zero or more tags** (`document_tags`).
  - **Branch Uniqueness Rule**: The same category name cannot appear twice along a single ancestor-to-descendant branch (e.g., `Engineering -> Engineering` is rejected with `409 Conflict`), while separate branches may reuse names (e.g., `Engineering -> Testing` and `QA -> Testing`).
  - Filtering by a parent category automatically traverses all descendant subcategories using a `WITH RECURSIVE` SQL CTE.
- **Line-Indexed Ingestion & Split-Pane Inspector**:
  - Structure-aware chunkers preserve exact 1-based `[start_line, end_line]` spans across normalized Markdown, repeating table headers across split Markdown tables.
  - Clicking any inline citation or source chip opens the **Source Line Viewer** scrolled directly to the cited lines.
- **Dual Human & AI Agent Interface**:
  - Built-in **AI Auto-Classifier** suggests or applies categories and tags on upload, post save, or on demand.
  - **Programmatic Agent Tool API** (`/api/agent/tools/schema` & `/api/agent/tools/execute`) exposes search, line reading, post creation/updating, taxonomy management, and auto-classification for external or internal AI agents.

---

## Quick Start

### 1. Prerequisites
- **Node.js 22+**
- **npm**

### 2. Install & Configure
```bash
npm install
cp .env.example .env
```

By default, no external API keys are required: the app boots with the **built-in Fake LLM & Fake Embedding providers** active so you can test ingestion, hybrid search, AI auto-classification, and streaming chat immediately.

### 3. Run in Development Mode
```bash
npm run dev
```
Open `http://localhost:3000`. On first launch against an empty database, the server seeds a starter hierarchy (`Engineering`, `Engineering/Architecture`, `Research`) and starter documents explaining the system.

### 4. Run Tests
```bash
npm test
```
All Vitest unit and HTTP integration tests execute in-memory using the deterministic Fake providers and `sqlite-vec` without making network calls.

### 5. Production Build & Start
```bash
npm run build
npm start
```

---

## How to Use the Application

### 1. Knowledge Base (`Knowledge Base` tab)
- **Organize Categories**: Use the left sidebar to create root categories or nested subcategories under an existing parent. Click any category to filter the document list (recursively includes child categories).
- **Filter with Multi-Tags**: Toggle one or more `#tags` and switch between **ANY** (`OR`) and **ALL** (`AND`) matching modes.
- **Upload Local Files**: Drag and drop files or click **Upload Files** (stored via `multer` under `data/uploads/YYYY/MM/`):
  - **PDF (`.pdf`)**: Select **PDF: Auto** (tries `pdfjs-dist` text extraction, falling back to Vision LLM or offline `tesseract.js` OCR for scanned pages), or force `text`, `vision`, or `ocr`.
  - **Markdown (`.md`, `.markdown`)**: Parses YAML frontmatter (`gray-matter`), preserves headings/tables, and indexes 1-based line numbers.
  - **Plain Text & Code (`.txt`, `.ts`, `.js`, `.json`, `.csv`, etc.)**: Wrapped cleanly in syntax-tagged code fences for line-accurate retrieval.
  - **Images (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`)**: Transcribed to Markdown via the configured Vision LLM (if enabled) or offline `tesseract.js` OCR.
- **Fetch Web URLs**: Click **Fetch URL** to retrieve external HTML pages safely (protected by SSRF checks against localhost/private IPs), extract clean article content with `@mozilla/readability`, and convert to Markdown with `turndown`.
- **Categorize Manually or via AI**: Click **Categorize** on any document row to assign a category and comma-separated tags manually, or click **AI Classify** to let the AI agent analyze the document and assign taxonomy automatically.
- **Inspect Source Lines**: Click any document row to open the split-pane **Source Line Viewer** with 1-based line numbers, rendered Markdown view, and chunk boundaries.

### 2. Write or Edit Posts (`Write Post` tab)
- Enter a title, choose a single hierarchical category (optional), and add multiple tags.
- Use the **Write / Split / Preview** modes with GitHub-Flavored Markdown support.
- Toggle **Let AI Agent suggest/apply category & tags on save** if you want the agent to categorize and tag the post automatically when saved.
- Click **Save & Index** to store, chunk, FTS5-index, and vector-embed the post immediately.

### 3. Ask the Agent (`Ask Agent` tab)
- Open **Filters** to scope retrieval to a specific category branch and/or tag set (**ANY** or **ALL**), and toggle local reranking.
- Submit a question. Watch the live collapsible **Agent Retrieval Trace** stream each stage over SSE:
  1. **Query Rewriter** expands the question into complementary semantic and keyword sub-queries.
  2. **Hybrid Search** runs `sqlite-vec` + `FTS5` + SQL RRF across sub-queries.
  3. **Reranker** (default: pure Node.js local BM25 cross-scorer) refines candidate order.
  4. **Self-Reflective Grader** evaluates chunk sufficiency; if insufficient and `maxIterations` has not been reached, it generates a refined search hint and retries.
  5. **Grounded Streaming Answer** streams tokens with clickable `[Title:start-end]` citations.
- Click any inline `[Title:start-end]` badge or bottom source card to open the **Source Line Viewer** with the cited line range highlighted and scrolled into view.

### 4. Configure Providers, Embeddings & Agent Tools (`Settings` tab)
- **LLM & Vision Providers**:
  - Choose between `fake`, `openai`, `anthropic`, `google`, `openai-compatible`, `anthropic-compatible`, `ollama`, `lm-studio`, and `llama-cpp`.
  - Optionally enable a faster/cheaper **Utility LLM** (for query rewriting, grading, and auto-tagging) and a **Vision LLM** (for images and scanned PDFs).
  - Toggle **Disable model reasoning / thinking** on the Primary LLM or Utility LLM (`reasoning: none` + `/no_think` directive) to suppress chain-of-thought reasoning on local/hybrid models (e.g. Qwen3/DeepSeek in LM Studio, Ollama, Gemini).
  - API keys are encrypted at rest with AES-256-GCM and always returned masked (`••••`) to the browser.
  - Use **Test Connection** to verify credentials/endpoints.
- **Embeddings, Reranker & Guardrails**:
  - Select an embedding provider, optionally set custom **Vector Dimensions** (or leave blank to auto-detect; supports API `dimensions` and Matryoshka L2 truncation), and click **Activate & Probe Model** to register or rebuild its dimension-locked `vec_chunks_m<id>` table.
  - Click **Re-Index Pending Chunks** to backfill embeddings for existing chunks into the newly activated model/dimension without re-uploading or re-parsing files.
  - Tune `Max Agent Retries (1–5)`, `Top-K Evidence Chunks`, and ingestion auto-classification defaults.
- **AI Agent Tool API Console**:
  - Inspect all JSON tool schemas and execute tools directly from the UI or via HTTP (`POST /api/agent/tools/execute`).

---

## Programmatic AI Agent API

External agents (CLI tools, IDE agents, orchestrators) can interact with the entire knowledge base programmatically:

- `GET /api/agent/tools/schema` — Returns JSON schemas for all 7 tools:
  - `search_knowledge_base`
  - `read_document_lines`
  - `create_or_update_post`
  - `list_categories_and_tags`
  - `create_category`
  - `assign_document_taxonomy`
  - `auto_classify_document`
- `POST /api/agent/tools/execute` — Body: `{ "tool": "<name>", "arguments": { ... } }`
- `POST /api/agent/classify/:id` — Body: `{ "apply": true | false }`

Example tool call:
```bash
curl -X POST http://localhost:3000/api/agent/tools/execute \
  -H "Content-Type: application/json" \
  -d '{
    "tool": "search_knowledge_base",
    "arguments": { "query": "hybrid search RRF", "topK": 5 }
  }'
```

---

## Environment Variables (`.env.example`)

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP server port |
| `DB_PATH` | `./data/rag.sqlite` | SQLite database file path |
| `UPLOADS_DIR` | `./data/uploads` | Local `multer` disk storage root |
| `APP_SECRET` | dev fallback key | Secret used for AES-256-GCM API key encryption in SQLite |
| `OPENAI_API_KEY` | — | Optional default OpenAI key |
| `ANTHROPIC_API_KEY` | — | Optional default Anthropic key |
| `GEMINI_API_KEY` | — | Optional default Google Gemini key |
| `COHERE_API_KEY` | — | Optional Cohere reranker key |
| `JINA_API_KEY` | — | Optional Jina reranker key |

---

## Possible Future Improvements & Roadmap

1. **Model Context Protocol (MCP) Server Mode**: Expose `tools.registry.ts` over stdio/SSE as a standard MCP server so Claude Desktop, Cursor, Gemini CLI, and other MCP clients can mount the knowledge base natively.
2. **Asynchronous Ingestion & Re-Indexing Worker Queue**: Move multi-hundred-page PDF OCR/Vision parsing and large embedding backfills into a persistent job runner (leveraging the existing `ingestion_jobs` table) with live SSE progress notifications and pause/resume controls.
3. **Additional Document Parsers (Pure Node.js)**: Add support for `.docx` (`mammoth`), `.xlsx`/`.csv` schema-aware row/sheet chunkers, `.epub`, and audio/video transcription (via Whisper-compatible or Gemini multimodal endpoints) with timestamped citations.
4. **Parent-Document & Contextual Retrieval Enrichment**: Generate short LLM contextual preambles per chunk during ingestion (Anthropic-style Contextual Retrieval) and support retrieving small child chunks while expanding to parent Markdown sections at synthesis time.
5. **RAG Evaluation & Observability Suite**: Add a golden Q&A dataset runner measuring `Recall@K`, `MRR`, `nDCG`, citation line-accuracy, and hallucination/faithfulness grading across different LLM and embedding configurations.
6. **Multi-User Authentication & Workspace Isolation**: Add session/API-token authentication, per-workspace namespaces, and read/write role permissions for shared team knowledge bases.
7. **Batch Export, Snapshot & Git Sync**: Export the entire knowledge base (posts, parsed Markdown, taxonomy YAML frontmatter, and conversation logs) as a portable `.zip` or sync posts bi-directionally with a local Git Markdown repository.
8. **Citation Span Verification & Confidence Highlighting**: Post-process streamed answers to verify that every `[Title:start-end]` citation matches an existing retrieved span and surface exact sentence-level diffs in the Source Line Viewer.
