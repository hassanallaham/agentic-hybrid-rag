# Agentic Hybrid RAG

**App name:** "agentic-hybrid-rag"

**Description:** production-grade, accurate, and maintainable easy to use local-first agentic RAG system with agentic query-rewriting and self-reflection (grading) steps and where vector search and relational metadata filtering will have near-zero network latency.

## 1- Tech stack:

Node.js
Express,
Knex,
better-sqlite3,
sqlite-vec,
multer,
and React

## 2. Architecture:

### A. True Hybrid Search (Vector + Keyword + Metadata):

Since vector search struggles with exact matches (acronyms, IDs, specific function names). We MUST combine sqlite-vec with SQLite’s built-in FTS5 (Full-Text Search) engine:

• **Pre-filtering:** Use standard SQL WHERE clauses on category_id and tags before or during search to narrow down the candidate pool.

• **Reciprocal Rank Fusion (RRF):** Run two parallel queries via knex.raw:

1. Top-K chunks from sqlite-vec (semantic similarity).
2. Top-K chunks from an FTS5 virtual table (BM25 keyword relevance).

Combine their ranks in Node.js using RRF: \(\text{Score} = \frac{1}{k + \text{rank}_{\text{vec}}} + \frac{1}{k + \text{rank}_{\text{fts}}}\) (where k = 60).

### B. Add an optional Cross-Encoder Reranker

Before passing chunks to the LLM to evaluate, (if user selected to run with rerank), pass the top 15–20 RRF results through a Reranker (e.g., Cohere Rerank, Jina Reranker, or a local ONNX cross-encoder model via @xenova/transformers). Rerankers score the (query, chunk) pair together and dramatically improve precision before the expensive LLM generation step.

### C. Contextual Retrieval & Line-Number Tracking

• **Accurate Line Numbers:** When parsing files into Markdown, inject or map line offsets immediately. Store start_line and end_line directly on every chunk row in SQLite so the LLM can cite exact lines reliably without guessing.

• **Contextual Headers:** Prepend document metadata to the text before embedding (e.g., [File: architecture.pdf | Category: Engineering | Section: Database] <chunk text>). Embed this enriched string, even if you display only the raw chunk text to the user.

### D. Agent Loop Guardrails

• **Max Iterations:** Hard-cap the agent’s search-and-evaluate loop to 2 or 3 retries to prevent infinite loops and runaway API costs.

• **Multi-Query Expansion:** Instead of rewriting the user's question into one query, have the agent generate 2–3 sub-queries (e.g., one broad conceptual query, one keyword-heavy query) to execute in parallel.

• **LLM Abstraction:** Use the Vercel AI SDK (ai) in Node.js. It natively supports OpenAI, Anthropic, Google Gemini, Ollama, LM Studio, and custom OpenAI/Anthropic-compatible endpoints with unified streaming (streamText) and structured output (generateObject for the grading step).

## 3. Parse Data Sources into Markdown

Since parsing quality dictates RAG quality, we need to avoid naive regex or basic text extractors where layout matters.

- For HTML (Web): we will use @mozilla/readability + jsdom + turndown. So readability strips navbars, ads, and footers to extract the main article; turndown converts the clean HTML into clean Markdown.

- For PDF: We will use three flows:
    - Tier 1 (Text PDFs): pdf-parse or pdfjs-dist.
    - Tier 2 (Complex/Tables/Scans - two flows): Vision LLM or Docling / Marker (via Python subprocess or API)

    Because standard JS PDF libraries mangle multi-column layouts and tables, for complex PDFs, we will provide a flow that spawn a lightweight Python worker running Docling/MarkItDown, and a flow that render PDF pages to images (pdf-to-img) and pass them to a cheap Vision model (e.g., Gemini Flash / GPT-4o-mini / local Qwen2-VL) with a prompt: "Transcribe this page into exact Markdown."

- For Photos / Images: We will use Multimodal Vision LLM (or tesseract.js for basic OCR): Use configured Vision-capable LLM (Cloud or local Ollama llava/qwen2-vl) to extract text, describe charts/diagrams, and output structured Markdown.

- For Plain Text / Logs: Use Native fs.readFile + Metadata wrapper: Wrap in Markdown code blocks if it contains code/logs, or preserve paragraph breaks directly.

- For Markdown: Use Native fs.readFile + gray-matter: Use gray-matter to strip and extract existing YAML frontmatter into your DB's category/tag fields cleanly.

## 4. Structure-Aware Chunking Within Embedding Token Limits

To ensure chunks respect document structure and never exceed the embedding model's context window (e.g., 512 tokens for bge-small or 8192 for text-embedding-3-small), use a Two-Pass Chunking Pipeline paired with a real tokenizer (not character counts).

### Step 1: Structure-Aware Splitting (Pass 1)

Use a strategy pattern based on the document's content/MIME type:

• **Markdown / HTML / Articles:** Split hierarchically by Markdown headers (#, ##, ###). Keep the parent header hierarchy attached to every sub-chunk.

• **Code / Technical Docs:** Use tree-sitter or LangChain's @langchain/textsplitters (RecursiveCharacterTextSplitter.fromLanguage('js' | 'python' | ...)) to split along class and function boundaries.

• **Tables (inside Markdown):** Never split a Markdown table mid-row. Keep the table header row (| Col A | Col B |) attached to every chunk if a massive table must be split by rows.

• **Plain Text / Narrative:** Split by double newlines (\n\n), falling back to sentence boundaries (intl.Segmenter built into Node.js).

### Step 2: Token-Enforced Sizing & Overlap (Pass 2)

Never rely on text.length / 4 to estimate tokens, as code and non-English text vary wildly.

1. Use js-tiktoken (for OpenAI/general models) or @huggingface/transformers AutoTokenizer (for local models like nomic-embed-text or bge) to count exact tokens.
2. Define MAX_TOKENS (e.g., embeddingModelLimit - 64 buffer for metadata headers) and OVERLAP_TOKENS (typically 10–15% of MAX_TOKENS).
3. If any chunk from Pass 1 exceeds MAX_TOKENS, pass it through a recursive splitter that measures length using your exact token counter function until every chunk fits safely beneath the limit.

## 5. Modular Folder & File Architecture

Organize the project as a clean eature/domain-based separation on the backend so adding a new LLM provider or file parser only requires adding one file.

```ASCII
rag-app/
├── package.json                  # Workspace root (npm/pnpm workspaces)
├── data/                         # Git-ignored runtime storage
│   ├── app.sqlite                # SQLite database (tables + vec0 + fts5)
│   └── uploads/                  # Raw uploaded files organized by YYYY/MM/
│
├── server/                       # Node.js + Express Backend
│   ├── src/
│   │   ├── index.js              # App bootstrap & graceful shutdown
│   │   ├── config/
│   │   │   └── env.js            # Validated env variables (Zod)
│   │   ├── db/
│   │   │   ├── knex.js           # Knex instance + better-sqlite3 + sqlite-vec loader
│   │   │   ├── migrations/       # Knex schema migrations (documents, chunks, vec_chunks, fts_chunks)
│   │   │   └── repositories/     # Clean data access layer (documentRepo, chunkRepo, vectorRepo)
│   │   ├── providers/            # Pluggable AI adapters (Factory Pattern)
│   │   │   ├── llm.factory.js    # Unified interface (Vercel AI SDK) for OpenAI, Anthropic, Gemini, Ollama, etc.
│   │   │   ├── embed.factory.js  # Unified embedding generator + model token limits registry
│   │   │   └── rerank.provider.js
│   │   ├── ingestion/            # Ingestion Pipeline
│   │   │   ├── pipeline.js       # Orchestrates: Save -> Parse -> Chunk -> Embed -> Store
│   │   │   ├── parsers/          # Strategy pattern per file type
│   │   │   │   ├── parser.factory.js
│   │   │   │   ├── pdf.parser.js
│   │   │   │   ├── web.parser.js
│   │   │   │   ├── image.parser.js
│   │   │   │   └── text.parser.js
│   │   │   └── chunkers/         # Structure-aware chunking strategies
│   │   │       ├── chunker.factory.js
│   │   │       ├── markdown.chunker.js
│   │   │       ├── code.chunker.js
│   │   │       └── tokenizer.js  # Exact token counting utility
│   │   ├── agent/                # Agentic Retrieval & Reasoning
│   │   │   ├── rag.agent.js      # State machine: Rewrite -> Hybrid Search -> Grade -> Stream
│   │   │   ├── query.rewriter.js
│   │   │   ├── hybrid.search.js  # Combines sqlite-vec + FTS5 via RRF + metadata filters
│   │   │   └── result.grader.js  # Evaluates if retrieved chunks answer the prompt
│   │   ├── api/                  # Express Routes & Controllers
│   │   │   ├── routes/
│   │   │   │   ├── documents.routes.js  # Upload (multer), URL ingest, tags/categories
│   │   │   │   ├── chat.routes.js       # SSE (Server-Sent Events) streaming endpoint
│   │   │   │   └── settings.routes.js   # Provider keys, model selection, chunking config
│   │   │   └── middlewares/
│   │   │       ├── upload.middleware.js # Multer config & file validation
│   │   │       └── error.middleware.js
│   │   └── utils/                # Line-number mappers, logger, RRF math
│   └── package.json
│
└── client/                       # React SPA (Vite + TypeScript/JS + Tailwind)
    ├── src/
    │   ├── api/                  # Typed fetch/SSE client hooks (TanStack Query)
    │   ├── components/
    │   │   ├── ui/               # Reusable primitives (buttons, modals, badges)
    │   │   ├── chat/             # Streaming message list, agent thinking steps, citation badges
    │   │   ├── documents/        # Dropzone uploader, category/tag manager, chunk inspector
    │   │   └── viewer/           # Markdown/Source viewer that highlights cited line numbers
    │   ├── pages/
    │   │   ├── ChatPage.jsx
    │   │   ├── KnowledgeBasePage.jsx
    │   │   └── SettingsPage.jsx
    │   ├── store/                # Client state (Zustand: active provider, selected filters)
    │   └── App.jsx
    └── package.json

```

### Key SQLite + Knex Implementation Note

When initializing knex.js with better-sqlite3, load sqlite-vec inside the pool.afterCreate hook and enable WAL mode so concurrent reads (during chat streaming) don't block writes (during background file ingestion):

```js
const knex = require("knex")({
	client: "better-sqlite3",
	connection: { filename: "./data/app.sqlite" },
	useNullAsDefault: true,
	pool: {
		afterCreate: (conn, done) => {
			conn.pragma("journal_mode = WAL");
			conn.pragma("foreign_keys = ON");
			sqliteVec.load(conn); // Loads sqlite-vec extension onto the connection
			done(null, conn);
		},
	},
});
```

### SQLite schema and queries:

The SQLite schema & knex.raw queries for combining sqlite-vec, FTS5, and tag/category filtering.
Notice that categories has branched hierarchical structure (categoriy can have many sub categories and category can belong to parent category) also category can NOT repeated in its own branch

To support hierarchical categories, multi-tags, full-text keyword search (FTS5), and vector search (sqlite-vec) inside a single SQLite database, the cleanest pattern is Metadata-First Candidate Filtering + Hybrid RRF (Reciprocal Rank Fusion).
Because sqlite-vec (vec0) virtual tables do not natively join well on arbitrary complex relational hierarchies during a KNN scan, you should first resolve the eligible chunk_ids using a Recursive CTE (for the category tree) and tag filters, and then restrict both FTS5 and sqlite-vec to those candidate chunks.

#### 1. Database Schema (Knex Migration):

Note two critical SQLite details:

1. vec0 dimension lock: sqlite-vec requires a fixed vector dimension at table creation (e.g., float[1536] for OpenAI or float[768] for nomic-embed-text). If you switch embedding models with different dimensions, either pad vectors to a unified size or maintain separate vec*chunks*<dim> tables.
2. Integer RowIDs: Both FTS5 and vec0 operate fastest when joined via SQLite’s native integer rowid (chunks.id).

```js
// migrations/20261130_init_rag_schema.js

exports.up = async function (knex) {
	// 1. Hierarchical Categories (Adjacency List)
	await knex.schema.createTable("categories", (t) => {
		t.increments("id").primary();
		t.string("name").notNullable();
		t.integer("parent_id")
			.unsigned()
			.nullable()
			.references("id")
			.inTable("categories")
			.onDelete("SET NULL");
		t.index(["parent_id"]);
	});

	// 2. Tags & Document-Tag Pivot
	await knex.schema.createTable("tags", (t) => {
		t.increments("id").primary();
		t.string("name").notNullable().unique();
	});

	// 3. Documents (Stores parsed Markdown & single category)
	await knex.schema.createTable("documents", (t) => {
		t.increments("id").primary();
		t.string("title").notNullable();
		t.string("file_path").notNullable();
		t.string("source_type").notNullable(); // 'pdf', 'html', 'image', 'md', 'txt'
		t.text("markdown_content").notNullable();
		t.integer("category_id")
			.unsigned()
			.nullable()
			.references("id")
			.inTable("categories")
			.onDelete("SET NULL");
		t.timestamp("created_at").defaultTo(knex.fn.now());
		t.index(["category_id"]);
	});

	await knex.schema.createTable("document_tags", (t) => {
		t.integer("document_id")
			.unsigned()
			.notNullable()
			.references("id")
			.inTable("documents")
			.onDelete("CASCADE");
		t.integer("tag_id")
			.unsigned()
			.notNullable()
			.references("id")
			.inTable("tags")
			.onDelete("CASCADE");
		t.primary(["document_id", "tag_id"]);
		t.index(["tag_id", "document_id"]);
	});

	// 4. Chunks (Holds text, exact line numbers, and metadata)
	await knex.schema.createTable("chunks", (t) => {
		t.increments("id").primary(); // Maps 1:1 to rowid in FTS5 and vec0
		t.integer("document_id")
			.unsigned()
			.notNullable()
			.references("id")
			.inTable("documents")
			.onDelete("CASCADE");
		t.integer("chunk_index").notNullable();
		t.text("content").notNullable(); // Raw markdown chunk
		t.text("contextual_content").notNullable(); // Header-enriched text used for embedding/FTS
		t.integer("start_line").notNullable();
		t.integer("end_line").notNullable();
		t.index(["document_id"]);
	});

	// 5. FTS5 Virtual Table (External Content pointing to `chunks`)
	await knex.raw(`
    CREATE VIRTUAL TABLE fts_chunks USING fts5(
      contextual_content,
      content='chunks',
      content_rowid='id',
      tokenize='porter unicode61'
    );
  `);

	// Triggers to keep FTS5 automatically synced with `chunks`
	await knex.raw(`
    CREATE TRIGGER chunks_ai AFTER INSERT ON chunks BEGIN
      INSERT INTO fts_chunks(rowid, contextual_content)
      VALUES (new.id, new.contextual_content);
    END;
  `);
	await knex.raw(`
    CREATE TRIGGER chunks_ad AFTER DELETE ON chunks BEGIN
      INSERT INTO fts_chunks(fts_chunks, rowid, contextual_content)
      VALUES ('delete', old.id, old.contextual_content);
    END;
  `);
	await knex.raw(`
    CREATE TRIGGER chunks_au AFTER UPDATE ON chunks BEGIN
      INSERT INTO fts_chunks(fts_chunks, rowid, contextual_content)
      VALUES ('delete', old.id, old.contextual_content);
      INSERT INTO fts_chunks(rowid, contextual_content)
      VALUES (new.id, new.contextual_content);
    END;
  `);

	// 6. sqlite-vec Virtual Table (Adjust 768 to your embedding dimension)
	await knex.raw(`
    CREATE VIRTUAL TABLE vec_chunks USING vec0(
      chunk_id INTEGER PRIMARY KEY,
      embedding float[768] distance_metric=cosine
    );
  `);
};

exports.down = async function (knex) {
	await knex.raw("DROP TABLE IF EXISTS vec_chunks");
	await knex.raw("DROP TRIGGER IF EXISTS chunks_au");
	await knex.raw("DROP TRIGGER IF EXISTS chunks_ad");
	await knex.raw("DROP TRIGGER IF EXISTS chunks_ai");
	await knex.raw("DROP TABLE IF EXISTS fts_chunks");
	await knex.schema.dropTableIfExists("chunks");
	await knex.schema.dropTableIfExists("document_tags");
	await knex.schema.dropTableIfExists("documents");
	await knex.schema.dropTableIfExists("tags");
	await knex.schema.dropTableIfExists("categories");
};
```

#### 2. Inserting Chunks & Embeddings Atomically

When saving chunks during ingestion, wrap the insert in a transaction and pass embeddings as a Float32Array buffer.

```js
async function insertDocumentChunks(knex, documentId, chunks) {
	return knex.transaction(async (trx) => {
		for (const chunk of chunks) {
			// 1. Insert into chunks (Trigger automatically populates fts_chunks)
			const [chunkId] = await trx("chunks").insert({
				document_id: documentId,
				chunk_index: chunk.index,
				content: chunk.content,
				contextual_content: chunk.contextualContent,
				start_line: chunk.startLine,
				end_line: chunk.endLine,
			});

			// 2. Convert JS number[] to Float32Array Buffer for sqlite-vec
			const vectorBuffer = Buffer.from(
				new Float32Array(chunk.embedding).buffer,
			);

			await trx.raw(
				`INSERT INTO vec_chunks (chunk_id, embedding) VALUES (?, ?)`,
				[BigInt(chunkId), vectorBuffer],
			);
		}
	});
}
```

#### 3. Hybrid Search Query (Recursive Categories + Tags + sqlite-vec + FTS5 + RRF)

This single knex.raw query handles:

1. Branch Traversal: Finds the target categoryId and all nested subcategories recursively.
2. Tag Filtering: Supports matching documents that have any of the given tags (or all tags via HAVING COUNT).
3. Parallel Retrieval: Runs sqlite-vec KNN search and FTS5 BM25 search restricted strictly to the filtered allowed_chunks.
4. RRF Fusion: Computes the Reciprocal Rank Fusion score directly in SQL and returns the top chunks with file metadata and line numbers.

```js
/**
 * Sanitize user query for FTS5 MATCH syntax (avoids syntax crashes on quotes/operators)
 */
function buildFtsQuery(rawQuery) {
	const tokens = rawQuery
		.replace(/[^\p{L}\p{N}\s]/gu, " ")
		.trim()
		.split(/\s+/)
		.filter(Boolean);

	if (tokens.length === 0) return null;
	// OR-joins tokens with prefix matching for broader recall
	return tokens.map((t) => `"${t}"*`).join(" OR ");
}

/**
 * Hybrid Search with Hierarchical Category & Multi-Tag Filtering
 */
async function hybridSearch(
	knex,
	{
		queryText,
		queryEmbedding,
		categoryId = null, // Includes this category + all descendants
		tagIds = [], // Array of tag IDs
		matchAllTags = false,
		topK = 10,
		candidatePool = 40,
		rrfK = 60,
	},
) {
	const vectorBuffer = Buffer.from(new Float32Array(queryEmbedding).buffer);
	const ftsQuery = buildFtsQuery(queryText);

	const hasCategory = categoryId !== null && categoryId !== undefined;
	const hasTags = Array.isArray(tagIds) && tagIds.length > 0;
	const tagPlaceholders = hasTags ? tagIds.map(() => "?").join(",") : "NULL";

	const sql = `
    WITH RECURSIVE
    -- 1. Resolve target category and all nested subcategories
    category_tree(id) AS (
      SELECT id FROM categories WHERE id = ?
      UNION ALL
      SELECT c.id FROM categories c
      INNER JOIN category_tree ct ON c.parent_id = ct.id
    ),

    -- 2. Filter documents by category branch and tags
    filtered_docs AS (
      SELECT d.id
      FROM documents d
      WHERE
        (? = 0 OR d.category_id IN (SELECT id FROM category_tree))
        AND (
          ? = 0 OR d.id IN (
            SELECT dt.document_id
            FROM document_tags dt
            WHERE dt.tag_id IN (${tagPlaceholders})
            GROUP BY dt.document_id
            ${matchAllTags && hasTags ? `HAVING COUNT(DISTINCT dt.tag_id) = ${tagIds.length}` : ""}
          )
        )
    ),

    -- 3. Eligible chunk IDs
    allowed_chunks AS (
      SELECT c.id
      FROM chunks c
      INNER JOIN filtered_docs fd ON c.document_id = fd.id
    ),

    -- 4. Semantic Vector Search (sqlite-vec) restricted to allowed_chunks
    vec_matches AS (
      SELECT
        chunk_id,
        row_number() OVER (ORDER BY distance ASC) AS vec_rank,
        distance
      FROM vec_chunks
      WHERE embedding MATCH ?
        AND k = ?
        AND chunk_id IN (SELECT id FROM allowed_chunks)
    ),

    -- 5. Full-Text Keyword Search (FTS5 BM25) restricted to allowed_chunks
    fts_matches AS (
      SELECT
        rowid AS chunk_id,
        row_number() OVER (ORDER BY bm25(fts_chunks) ASC) AS fts_rank
      FROM fts_chunks
      WHERE ? IS NOT NULL
        AND fts_chunks MATCH ?
        AND rowid IN (SELECT id FROM allowed_chunks)
      LIMIT ?
    ),

    -- 6. Reciprocal Rank Fusion (RRF)
    combined AS (
      SELECT
        COALESCE(v.chunk_id, f.chunk_id) AS chunk_id,
        (
          COALESCE(1.0 / (? + v.vec_rank), 0.0) +
          COALESCE(1.0 / (? + f.fts_rank), 0.0)
        ) AS rrf_score,
        v.distance AS vec_distance,
        v.vec_rank,
        f.fts_rank
      FROM vec_matches v
      FULL OUTER JOIN fts_matches f ON v.chunk_id = f.chunk_id
    )

    -- 7. Hydrate chunks with document metadata & exact line numbers
    SELECT
      c.id AS chunk_id,
      c.content,
      c.start_line,
      c.end_line,
      d.id AS document_id,
      d.title AS document_title,
      d.file_path,
      cat.name AS category_name,
      cb.rrf_score,
      cb.vec_distance,
      cb.vec_rank,
      cb.fts_rank
    FROM combined cb
    INNER JOIN chunks c ON c.id = cb.chunk_id
    INNER JOIN documents d ON d.id = c.document_id
    LEFT JOIN categories cat ON cat.id = d.category_id
    ORDER BY cb.rrf_score DESC
    LIMIT ?;
  `;

	const bindings = [
		hasCategory ? categoryId : -1,
		hasCategory ? 1 : 0,
		hasTags ? 1 : 0,
		...(hasTags ? tagIds : []),
		vectorBuffer,
		candidatePool,
		ftsQuery,
		ftsQuery || "",
		candidatePool,
		rrfK,
		rrfK,
		topK,
	];

	const rows = await knex.raw(sql, bindings);
	return rows;
}
```

**Important Performance Note on vec0 Filtering:**

In sqlite-vec, when chunk_id IN (SELECT id FROM allowed_chunks) is evaluated alongside k = ?:

• Make sure your sqlite-vec version is >= 0.1.6 (which supports IN subqueries natively during KNN traversal rather than post-filtering).

• If your database grows beyond ~250,000 chunks and you frequently filter by top-level categories, consider adding category_id as a metadata column directly inside the vec0 virtual table (CREATE VIRTUAL TABLE vec_chunks USING vec0(chunk_id INTEGER PRIMARY KEY, category_id INTEGER, embedding float[768])) so sqlite-vec can partition its index scan before computing distances.

#### handle dynamic embedding dimensions in SQLite if a user switches between models (e.g., 768d Ollama vs 1536d OpenAI):

Because sqlite-vec (vec0) requires a fixed vector dimension at table creation (float[768] vs float[1536]) and vectors from different embedding models live in incompatible mathematical spaces (meaning you can never compare a 768d Ollama vector against a 1536d OpenAI vector), the best architecture is Dimension-Partitioned Virtual Tables paired with an Embedding Space Registry.
This lets users switch models seamlessly without losing previously indexed documents, crashing SQLite, or having to re-index everything upfront unless they want to.

**1. Database Schema: Embedding Spaces & Dynamic vec0 Tables**

Instead of a single hardcoded vec_chunks table, create an embedding_models registry table and generate vec0 virtual tables dynamically on demand using a naming convention like vec_chunks_m1, vec_chunks_m2 (keyed by model ID, not just dimension, because two different 768d models like nomic-embed-text and bge-base-en are also mathematically incompatible).

```js
// migrations/20261130_embedding_models.js
exports.up = async function (knex) {
	await knex.schema.createTable("embedding_models", (t) => {
		t.increments("id").primary();
		t.string("provider").notNullable(); // e.g., 'ollama', 'openai', 'gemini'
		t.string("model_name").notNullable(); // e.g., 'nomic-embed-text', 'text-embedding-3-small'
		t.integer("dimensions").notNullable(); // e.g., 768, 1536
		t.string("table_name").notNullable().unique(); // e.g., 'vec_chunks_m1'
		t.boolean("is_active").defaultTo(false);
		t.unique(["provider", "model_name"]);
	});
};

exports.down = async function (knex) {
	await knex.schema.dropTableIfExists("embedding_models");
};
```

**2. Dynamic vec0 Provisioner Service**

Whenever a user selects or saves a new embedding model in your Settings UI, run this helper to ensure its dedicated vec0 table exists.

```js
// server/src/db/vectorTableManager.js

/**
 * Registers an embedding model and creates its dedicated sqlite-vec table if missing.
 */
async function ensureEmbeddingModelTable(
	knex,
	{ provider, modelName, dimensions, setActive = true },
) {
	// Validate dimensions is a safe positive integer to prevent SQL injection
	const dim = Number(dimensions);
	if (!Number.isInteger(dim) || dim <= 0 || dim > 8192) {
		throw new Error(`Invalid vector dimensions: ${dimensions}`);
	}

	return knex.transaction(async (trx) => {
		let model = await trx("embedding_models")
			.where({ provider, model_name: modelName })
			.first();

		if (!model) {
			// Insert placeholder to get auto-increment ID
			const [id] = await trx("embedding_models").insert({
				provider,
				model_name: modelName,
				dimensions: dim,
				table_name: "pending",
				is_active: false,
			});

			const tableName = `vec_chunks_m${id}`;
			await trx("embedding_models")
				.where({ id })
				.update({ table_name: tableName });

			// Create the virtual table with exact dimensions
			await trx.raw(`
        CREATE VIRTUAL TABLE IF NOT EXISTS ${tableName} USING vec0(
          chunk_id INTEGER PRIMARY KEY,
          embedding float[${dim}] distance_metric=cosine
        );
      `);

			model = await trx("embedding_models").where({ id }).first();
		} else if (model.dimensions !== dim) {
			throw new Error(
				`Model ${provider}/${modelName} already registered with ${model.dimensions}d, got ${dim}d.`,
			);
		}

		if (setActive) {
			await trx("embedding_models").update({ is_active: false });
			await trx("embedding_models")
				.where({ id: model.id })
				.update({ is_active: true });
			model.is_active = true;
		}

		return model; // { id, provider, model_name, dimensions, table_name, is_active }
	});
}

/**
 * Auto-detects dimensions by running a 1-word test embedding on the selected provider
 */
async function registerAndActivateModel(
	knex,
	embedder,
	{ provider, modelName },
) {
	const sampleVector = await embedder.embed("dimension probe");
	return ensureEmbeddingModelTable(knex, {
		provider,
		modelName,
		dimensions: sampleVector.length,
		setActive: true,
	});
}
```

**3. Updating Ingestion, Deletion, and Hybrid Search**

A. Ingestion (Write to Active Model's Table)

```js
async function insertChunkEmbedding(
	knex,
	activeModel,
	chunkId,
	embeddingArray,
) {
	if (embeddingArray.length !== activeModel.dimensions) {
		throw new Error(
			`Dimension mismatch: expected ${activeModel.dimensions}, received ${embeddingArray.length}`,
		);
	}

	const vectorBuffer = Buffer.from(new Float32Array(embeddingArray).buffer);
	await knex.raw(
		`INSERT INTO ${activeModel.table_name} (chunk_id, embedding) VALUES (?, ?)`,
		[BigInt(chunkId), vectorBuffer],
	);
}
```

B. Document Deletion (Clean Up Across All Vector Tables)

Because sqlite-vec virtual tables do not support SQL ON DELETE CASCADE foreign keys, delete the document's chunk_ids from every registered vec_chunks_m\* table when a document is deleted:

```js
async function deleteDocumentVectors(knex, documentId) {
	const models = await knex("embedding_models").select("table_name");
	for (const { table_name } of models) {
		await knex.raw(
			`DELETE FROM ${table_name} WHERE chunk_id IN (SELECT id FROM chunks WHERE document_id = ?)`,
			[documentId],
		);
	}
}
```

C. Hybrid Search (Query the Active Table)

In your hybridSearch query, simply fetch the active model (const activeModel = await knex('embedding_models').where({ is_active: true }).first()) and interpolate ${activeModel.table_name} into the vec_matches CTE:

```sql
vec_matches AS (
  SELECT
    chunk_id,
    row_number() OVER (ORDER BY distance ASC) AS vec_rank,
    distance
  FROM ${activeModel.table_name}
  WHERE embedding MATCH ?
    AND k = ?
    AND chunk_id IN (SELECT id FROM allowed_chunks)
)

```

**4. Handling Model Switches Gracefully in the UX**

When a user switches from Ollama (768d) to OpenAI (1536d), existing chunks in chunks won't yet have rows in vec_chunks_m2. Handle this cleanly with two features:

1. Background Re-Indexing Queue (Zero Re-Parsing):

    Because you already saved contextual_content in the chunks table during initial ingestion, re-indexing for a new embedding model does not require re-parsing PDFs or re-chunking text. You simply query chunks missing from the new table and batch-embed them:

    ```sql
    SELECT id, contextual_content
    FROM chunks
    WHERE id NOT IN (SELECT chunk_id FROM vec_chunks_m2)
    LIMIT 50;

    ```

2. FTS5 Fallback During Re-Indexing:

    In your hybridSearch query (using FULL OUTER JOIN + COALESCE from earlier), even while a background re-index is 10% complete, 100% of your documents remain immediately searchable via FTS5 keyword search, and vector results seamlessly blend in as the background worker populates vec_chunks_m2.

### structure-aware Markdown chunker that preserves exact start_line and end_line numbers and enforces token limits:

To build a structure-aware Markdown chunker that guarantees exact 1-based start_line and end_line numbers while strictly staying below your embedding model's token limit, the cleanest approach is a Line-Indexed AST/Block Parser + Token-Budget Merger.
Instead of splitting strings with regex (which destroys line offsets), you walk the Markdown line-by-line once to parse it into atomic structural blocks (Headings, Fenced Code Blocks, Tables, Lists, Paragraphs), tag each block with its exact [startLine, endLine] and current heading breadcrumb, and then merge or sub-split blocks using an exact tokenizer.

#### 1. Exact Tokenizer Utility (server/src/ingestion/chunkers/tokenizer.js)

Install js-tiktoken (npm install js-tiktoken) for fast, zero-dependency token counting in Node.js. It matches OpenAI models natively and serves as a conservative upper bound for local models (like nomic-embed-text or bge) when paired with a small safety buffer.

```js
import { getEncoding } from "js-tiktoken";

// cl100k_base is standard and slightly conservative for most SentencePiece/BPE local models
const encoder = getEncoding("cl100k_base");

export function countTokens(text) {
	if (!text) return 0;
	return encoder.encode(text).length;
}
```

#### 2. Structure-Aware Markdown Chunker (server/src/ingestion/chunkers/markdown.chunker.js)

This module handles:

1. Atomic Fenced Code Blocks (``` / ~~~): Never splits inside a code block unless the code block itself exceeds the model's max token limit.
2. Atomic Markdown Tables: Keeps table headers (| Col A | Col B | + separator) attached if a giant table must be split across multiple chunks.
3. Heading Breadcrumbs: Tracks # H1 > ## H2 > ### H3 and prepends them to contextualContent for higher retrieval accuracy, while keeping content pure so line numbers match the stored documents.markdown_content 1:1.
4. Hard Token Enforcement: Automatically sub-splits oversized blocks by line/sentence boundaries so no chunk ever fails an embedding API call.

````js
import { countTokens } from "./tokenizer.js";

/**
 * Splits Markdown into structure-aware chunks with exact 1-based line numbers
 * and guaranteed token limits.
 */
export function chunkMarkdown(markdown, options = {}) {
	const {
		documentTitle = "Untitled",
		categoryPath = "",
		maxTokens = 512, // Embedding model context limit (e.g., 512 for bge/nomic, 8191 for OpenAI)
		overlapTokens = 64, // Token overlap between consecutive chunks in the same section
		safetyBuffer = 32, // Reserve tokens for special BOS/EOS tokens
	} = options;

	const effectiveMaxTokens = maxTokens - safetyBuffer;
	const lines = markdown.replace(/\r\n/g, "\n").split("\n");

	// Pass 1: Parse lines into structural blocks with exact 1-based line numbers
	const blocks = parseMarkdownBlocks(lines);

	// Pass 2: Merge blocks into chunks respecting section boundaries and token budgets
	const rawChunks = packBlocksIntoChunks(blocks, {
		documentTitle,
		categoryPath,
		effectiveMaxTokens,
		overlapTokens,
	});

	return rawChunks.map((chunk, idx) => ({
		index: idx,
		content: chunk.content,
		contextualContent: chunk.contextualContent,
		startLine: chunk.startLine,
		endLine: chunk.endLine,
		tokenCount: chunk.tokenCount,
	}));
}

/**
 * Pass 1: Line-by-line state machine that preserves exact line numbers
 * and keeps code blocks, tables, and headings intact.
 */
function parseMarkdownBlocks(lines) {
	const blocks = [];
	const headingStack = []; // [{ level: 1, text: 'Intro' }, ...]

	let i = 0;
	while (i < lines.length) {
		const line = lines[i];
		const lineNum = i + 1; // 1-based index

		// Skip standalone blank lines between blocks
		if (line.trim() === "") {
			i++;
			continue;
		}

		// 1. ATX Headings (# through ######)
		const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
		if (headingMatch) {
			const level = headingMatch[1].length;
			const text = headingMatch[2].replace(/#+\s*$/, "").trim();

			// Pop headings of equal or deeper level
			while (
				headingStack.length > 0 &&
				headingStack[headingStack.length - 1].level >= level
			) {
				headingStack.pop();
			}
			headingStack.push({ level, text });

			blocks.push({
				type: "heading",
				headingPath: headingStack.map((h) => h.text).join(" > "),
				startLine: lineNum,
				endLine: lineNum,
				lines: [line],
			});
			i++;
			continue;
		}

		// 2. Fenced Code Blocks (``` or ~~~)
		const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
		if (fenceMatch) {
			const fence = fenceMatch[2];
			const startLine = lineNum;
			const blockLines = [line];
			i++;

			while (i < lines.length) {
				blockLines.push(lines[i]);
				if (lines[i].trim().startsWith(fence[0].repeat(fence.length))) {
					i++;
					break;
				}
				i++;
			}

			blocks.push({
				type: "code",
				headingPath: headingStack.map((h) => h.text).join(" > "),
				startLine,
				endLine: startLine + blockLines.length - 1,
				lines: blockLines,
			});
			continue;
		}

		// 3. Markdown Tables (Header line + |---| separator line)
		if (
			line.includes("|") &&
			i + 1 < lines.length &&
			/^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
		) {
			const startLine = lineNum;
			const tableHeader = [lines[i], lines[i + 1]];
			const blockLines = [...tableHeader];
			i += 2;

			while (
				i < lines.length &&
				lines[i].includes("|") &&
				lines[i].trim() !== ""
			) {
				blockLines.push(lines[i]);
				i++;
			}

			blocks.push({
				type: "table",
				tableHeader,
				headingPath: headingStack.map((h) => h.text).join(" > "),
				startLine,
				endLine: startLine + blockLines.length - 1,
				lines: blockLines,
			});
			continue;
		}

		// 4. Paragraphs / Lists / Blockquotes (read until blank line or new block start)
		const startLine = lineNum;
		const blockLines = [];
		while (i < lines.length) {
			const curr = lines[i];
			if (curr.trim() === "") break;
			if (/^#{1,6}\s+/.test(curr)) break;
			if (/^(\s*)(`{3,}|~{3,})/.test(curr)) break;
			blockLines.push(curr);
			i++;
		}

		blocks.push({
			type: "paragraph",
			headingPath: headingStack.map((h) => h.text).join(" > "),
			startLine,
			endLine: startLine + blockLines.length - 1,
			lines: blockLines,
		});
	}

	return blocks;
}

/**
 * Pass 2: Packs atomic blocks into token-bounded chunks, splitting oversized
 * blocks cleanly without losing line numbers.
 */
function packBlocksIntoChunks(
	blocks,
	{ documentTitle, categoryPath, effectiveMaxTokens, overlapTokens },
) {
	const chunks = [];
	let currentLines = [];
	let currentStartLine = null;
	let currentEndLine = null;
	let currentHeadingPath = "";

	const buildHeaderPrefix = (headingPath) => {
		const parts = [`Document: ${documentTitle}`];
		if (categoryPath) parts.push(`Category: ${categoryPath}`);
		if (headingPath) parts.push(`Section: ${headingPath}`);
		return `[${parts.join(" | ")}]\n`;
	};

	const flushChunk = () => {
		if (currentLines.length === 0) return;
		const content = currentLines.join("\n");
		const contextualContent = `${buildHeaderPrefix(currentHeadingPath)}${content}`;
		chunks.push({
			content,
			contextualContent,
			startLine: currentStartLine,
			endLine: currentEndLine,
			tokenCount: countTokens(contextualContent),
		});
		currentLines = [];
		currentStartLine = null;
		currentEndLine = null;
	};

	for (const block of blocks) {
		// Force flush when entering a major new heading section so topics don't bleed together
		if (block.type === "heading" && currentLines.length > 0) {
			flushChunk();
		}

		const headerTokens = countTokens(buildHeaderPrefix(block.headingPath));
		const availableTokens = effectiveMaxTokens - headerTokens;

		// Case A: The single block itself is larger than the entire token window -> sub-split it
		const blockText = block.lines.join("\n");
		if (countTokens(blockText) > availableTokens) {
			flushChunk();
			const subChunks = splitOversizedBlock(
				block,
				availableTokens,
				overlapTokens,
			);
			for (const sub of subChunks) {
				const content = sub.lines.join("\n");
				const contextualContent = `${buildHeaderPrefix(block.headingPath)}${content}`;
				chunks.push({
					content,
					contextualContent,
					startLine: sub.startLine,
					endLine: sub.endLine,
					tokenCount: countTokens(contextualContent),
				});
			}
			continue;
		}

		// Case B: Check if adding this block to the current chunk exceeds the limit
		const candidateLines =
			currentLines.length > 0
				? [...currentLines, "", ...block.lines]
				: [...block.lines];
		const candidateTokens = countTokens(candidateLines.join("\n"));

		if (candidateTokens <= availableTokens) {
			if (currentStartLine === null) {
				currentStartLine = block.startLine;
				currentHeadingPath = block.headingPath;
			}
			currentLines = candidateLines;
			currentEndLine = block.endLine;
		} else {
			// Flush current chunk, then seed next chunk with trailing overlap lines if from same section
			const prevLines = [...currentLines];
			const prevEndLine = currentEndLine;
			const prevHeading = currentHeadingPath;
			flushChunk();

			const overlap =
				prevHeading === block.headingPath
					? extractTrailingOverlap(
							prevLines,
							prevEndLine,
							overlapTokens,
						)
					: null;

			if (
				overlap &&
				countTokens(
					[...overlap.lines, "", ...block.lines].join("\n"),
				) <= availableTokens
			) {
				currentStartLine = overlap.startLine;
				currentLines = [...overlap.lines, "", ...block.lines];
			} else {
				currentStartLine = block.startLine;
				currentLines = [...block.lines];
			}
			currentEndLine = block.endLine;
			currentHeadingPath = block.headingPath;
		}
	}

	flushChunk();
	return chunks;
}

/**
 * Splits an oversized table, code block, or paragraph line-by-line while preserving
 * exact line numbers (and repeating table headers on each sub-chunk).
 */
function splitOversizedBlock(block, availableTokens, overlapTokens) {
	const results = [];
	const isTable = block.type === "table" && block.tableHeader;
	const headerLines = isTable ? block.tableHeader : [];
	const startIdx = isTable ? 2 : 0;

	let accLines = [...headerLines];
	let accStartLine = block.startLine;

	for (let idx = startIdx; idx < block.lines.length; idx++) {
		const line = block.lines[idx];
		const lineNum = block.startLine + idx;

		// Edge case: A single minified line exceeds availableTokens -> slice by words/characters
		if (
			countTokens(line) >
			availableTokens - countTokens(headerLines.join("\n"))
		) {
			if (accLines.length > headerLines.length) {
				results.push({
					startLine: accStartLine,
					endLine: lineNum - 1,
					lines: accLines,
				});
				accLines = [...headerLines];
			}
			const pieces = sliceLongSingleLine(line, availableTokens);
			for (const piece of pieces) {
				results.push({
					startLine: lineNum,
					endLine: lineNum,
					lines: [piece],
				});
			}
			accStartLine = lineNum + 1;
			continue;
		}

		const nextLines = [...accLines, line];
		if (countTokens(nextLines.join("\n")) <= availableTokens) {
			if (accLines.length === headerLines.length) {
				accStartLine =
					isTable && results.length === 0 ? block.startLine : lineNum;
			}
			accLines = nextLines;
		} else {
			results.push({
				startLine: accStartLine,
				endLine: lineNum - 1,
				lines: accLines,
			});

			// Carry overlap lines if not a table
			if (!isTable && overlapTokens > 0) {
				const overlap = extractTrailingOverlap(
					accLines,
					lineNum - 1,
					overlapTokens,
				);
				accLines = overlap ? [...overlap.lines, line] : [line];
				accStartLine = overlap ? overlap.startLine : lineNum;
			} else {
				accLines = [...headerLines, line];
				accStartLine = lineNum;
			}
		}
	}
	if (accLines.length > headerLines.length) {
		results.push({
			startLine: accStartLine,
			endLine: block.endLine,
			lines: accLines,
		});
	}
	return results;
}
function extractTrailingOverlap(lines, endLine, overlapTokens) {
	if (!lines || lines.length === 0 || overlapTokens <= 0) return null;
	const kept = [];
	let tokens = 0;
	for (let i = lines.length - 1; i >= 0; i--) {
		const lineTokens = countTokens(lines[i]);
		if (tokens + lineTokens > overlapTokens) break;
		kept.unshift(lines[i]);
		tokens += lineTokens;
	}
	if (kept.length === 0) return null;
	return {
		lines: kept,
		startLine: endLine - kept.length + 1,
	};
}
function sliceLongSingleLine(line, maxTokens) {
	const words = line.split(/(\s+)/);
	const slices = [];
	let current = "";
	for (const word of words) {
		if (countTokens(current + word) <= maxTokens) {
			current += word;
		} else {
			if (current) slices.push(current);
			current = word;
		}
	}
	if (current) slices.push(current);
	return slices;
}
````

#### 3. Connecting Chunker Limits Dynamically to Your Active Embedding Model

In your ingestion pipeline, look up the active model's `max_tokens` (stored in `embedding_models` alongside `dimensions`) so that switching from a `512`-token local model to an `8192`-token cloud model automatically adjusts chunk sizes:

```javascript
// Example usage inside server/src/ingestion/pipeline.js
const chunks = chunkMarkdown(parsedMarkdown, {
	documentTitle: doc.title,
	categoryPath: "Engineering > Backend > SQLite",
	maxTokens: activeEmbeddingModel.max_tokens || 512,
	overlapTokens: Math.min(
		64,
		Math.floor((activeEmbeddingModel.max_tokens || 512) * 0.12),
	),
});
```

#### 4. How Line Citations Work in the Agent Prompt & React Viewer

Because every chunk carries start_line and end_line mapped directly against documents.markdown_content:

1. Prompting the LLM: Pass retrieved chunks formatted as:

```text
[Source: doc_id=12 | File: architecture.md | Lines: 42-68]
<chunk.content>

```

1. Instruct the LLM: "Cite sources inline using [architecture.md:42-68]."
2. React Citation Highlighting: When the user clicks [architecture.md:42-68] in the chat UI, your React viewer loads documents.markdown_content, splits by \n, renders line numbers in the left gutter, and highlights & auto-scrolls directly to lines 42..68.

### The Agentic RAG state machine (rag.agent.js) showing query rewriting, result grading, loop guardrails, and SSE streaming to React?

To build a responsive, transparent Agentic RAG pipeline, your backend should stream typed Server-Sent Events (SSE) so your React SPA can render live agent progress badges (e.g., "Rewriting query...", "Searching 3 sub-queries...", "Evaluating 8 chunks...", "Refining search...") before smoothly streaming the final cited Markdown answer.
Below is the complete implementation using Vercel AI SDK (ai + zod), Express SSE, and your hybridSearch repository.

1. The Agentic RAG State Machine (server/src/agent/rag.agent.js)

This state machine implements:

• Multi-Query Rewriting (generateObject): Expands the user's prompt into 2–3 complementary search queries (semantic + keyword-focused) using conversation history for context.

• Parallel Hybrid Search + RRF Deduplication: Executes hybridSearch for each generated sub-query and merges duplicate chunks across runs by keeping their highest RRF score.

• Self-Reflective Result Grader (generateObject): Evaluates whether the retrieved chunks actually contain enough evidence to answer the user's question. If not, it diagnoses what is missing and feeds that feedback into the next retry loop.

• Loop Guardrails: Hard-caps retries (maxIterations = 3), tracks previously searched queries to avoid repeating identical searches, and exits early if zero new chunks are found.

• Cited Answer Streaming (streamText): Streams tokens to the client with strict instructions to cite [filename:startLine-endLine].
