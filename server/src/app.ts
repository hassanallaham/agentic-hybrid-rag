import fs from 'node:fs';
import express, { type Express } from 'express';
import { env } from './config/env.ts';
import type { DB } from './db/knex.ts';
import { errorMiddleware } from './api/middlewares/error.middleware.ts';
import { createAgentRouter } from './api/routes/agent.routes.ts';
import { createChatRouter } from './api/routes/chat.routes.ts';
import { createDocumentsRouter } from './api/routes/documents.routes.ts';
import { createSettingsRouter } from './api/routes/settings.routes.ts';
import { createTaxonomyRouter } from './api/routes/taxonomy.routes.ts';

export function createApp(opts: { db: DB; uploadsDir?: string }): Express {
  const uploadsDir = opts.uploadsDir ?? env.UPLOADS_DIR;
  fs.mkdirSync(uploadsDir, { recursive: true });

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));

  app.use('/api', (req, res, next) => {
    const startedAt = Date.now();
    res.on('finish', () => {
      const elapsed = Date.now() - startedAt;
      if (process.env.NODE_ENV !== 'test') {
        console.log(`[API] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${elapsed}ms)`);
      }
    });
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', runtime: 'nodejs', sqliteVec: true });
  });

  app.use('/api', createDocumentsRouter(opts.db, uploadsDir));
  app.use('/api', createTaxonomyRouter(opts.db));
  app.use('/api', createChatRouter(opts.db));
  app.use('/api', createAgentRouter(opts.db));
  app.use('/api', createSettingsRouter(opts.db));

  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  app.use(errorMiddleware);
  return app;
}
