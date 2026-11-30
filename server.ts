import 'dotenv/config';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { env } from './server/src/config/env.ts';
import { closeDb, getDb } from './server/src/db/knex.ts';
import { createCategory } from './server/src/db/repositories/taxonomyRepo.ts';
import { ensureSchema } from './server/src/db/schema.ts';
import { ensureEmbeddingModelTable } from './server/src/db/vectorTableManager.ts';
import { ingestPost } from './server/src/ingestion/pipeline.ts';
import { createApp } from './server/src/app.ts';

async function seedStarterWorkspace() {
  const db = getDb();
  const docCountRow = (await db('documents').count<{ count: number }>('id as count').first()) ?? {
    count: 0,
  };
  const catCountRow = (await db('categories').count<{ count: number }>('id as count').first()) ?? {
    count: 0,
  };

  if (Number(docCountRow.count) === 0 && Number(catCountRow.count) === 0) {
    const eng = await createCategory(db, 'Engineering', null);
    const backend = await createCategory(db, 'Backend', eng.id);
    const sqlite = await createCategory(db, 'SQLite & Vector Search', backend.id);
    const guides = await createCategory(db, 'Product Guides', null);

    await ingestPost(db, {
      title: 'Hybrid RAG Architecture Guide',
      categoryId: sqlite.id,
      tagNames: ['architecture', 'sqlite-vec', 'fts5', 'rrf'],
      markdownContent: [
        '# Hybrid RAG Architecture Guide',
        '',
        '## Why Combine Vector Search with FTS5',
        'Vector embeddings excel at semantic similarity and paraphrased concepts, while SQLite FTS5 with BM25 excels at exact identifiers, error codes, and function names.',
        'Combining both rankings via Reciprocal Rank Fusion (RRF with k = 60) ensures high recall across conceptual and exact queries.',
        '',
        '## Line-Level Citations',
        'Every chunk stores 1-based `start_line` and `end_line` coordinates mapped directly against the normalized Markdown document.',
        'When the agent cites `[Hybrid RAG Architecture Guide:8-11]`, clicking the reference scrolls the Source Viewer straight to those exact lines.',
        '',
        '## Dynamic Embedding Spaces',
        'Switching between a 384-dimensional local model and a 1536-dimensional cloud model provisions a dedicated `vec_chunks_m<id>` virtual table without re-parsing files.',
      ].join('\n'),
    });

    await ingestPost(db, {
      title: 'Quick Start & Agent Workflows',
      categoryId: guides.id,
      tagNames: ['quickstart', 'providers', 'agent'],
      markdownContent: [
        '# Quick Start & Agent Workflows',
        '',
        '## Dual Human and AI Operation',
        'Human users can author Markdown posts, upload local files (PDF, Markdown, text, code, images, HTML) via Multer, and fetch web pages.',
        'The built-in AI Agent can automatically categorize documents into the branched hierarchy, assign multi-tags, rewrite multi-query searches, and evaluate retrieval sufficiency before streaming answers.',
        '',
        '## Supported Providers',
        'Out of the box, the system runs with deterministic Fake providers for zero-config testing and development.',
        'In Settings, you can connect OpenAI, Anthropic, Google Gemini, OpenAI-compatible, Anthropic-compatible, Ollama, LM Studio, or llama.cpp.',
      ].join('\n'),
    });
  }
}

async function main() {
  const db = getDb();
  await ensureSchema(db);
  await ensureEmbeddingModelTable(db, {
    provider: 'fake',
    modelName: 'fake-embed-384',
    dimensions: 384,
    maxTokens: 512,
    setActive: true,
  });

  await seedStarterWorkspace();

  const app = createApp({ db, uploadsDir: env.UPLOADS_DIR });
  const isProd = env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });

    app.use(vite.middlewares);

    app.use('*', async (req, res, next) => {
      if (req.originalUrl.startsWith('/api')) {
        next();
        return;
      }
      try {
        const indexPath = path.resolve('index.html');
        const template = await fs.readFile(indexPath, 'utf8');
        const html = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        next(err);
      }
    });
  } else {
    const distDir = path.resolve('dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);

  server.listen(env.PORT, '0.0.0.0', () => {
    console.log(`agentic-hybrid-rag server listening on http://0.0.0.0:${env.PORT}`);
  });

  const shutdown = async () => {
    server.close(async () => {
      await closeDb();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
