import { Router } from 'express';
import { z } from 'zod';
import type { DB } from '../../db/knex.ts';
import {
  getPublicSettings,
  getSettings,
  updateSettings,
  type AppSettings,
} from '../../db/repositories/settingsRepo.ts';
import {
  ensureEmbeddingModelTable,
  getReindexStatus,
  listEmbeddingModels,
  runReindexBatch,
} from '../../db/vectorTableManager.ts';
import { createEmbedder } from '../../providers/embed.factory.ts';
import { testLlmConnection } from '../../providers/llm.factory.ts';

let activeReindexInProgress = false;

export function createSettingsRouter(db: DB): Router {
  const router = Router();

  router.get('/settings', async (_req, res, next) => {
    try {
      const settings = await getPublicSettings(db);
      res.json(settings);
    } catch (err) {
      next(err);
    }
  });

  router.put('/settings', async (req, res, next) => {
    try {
      const patch = req.body as Partial<AppSettings>;
      const updated = await updateSettings(db, patch);
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.post('/settings/test-provider', async (req, res, next) => {
    try {
      const body = z
        .object({
          target: z.enum(['llm', 'utilityLlm', 'visionLlm', 'embedding']).default('llm'),
        })
        .parse(req.body ?? {});

      const settings = await getSettings(db);

      if (body.target === 'embedding') {
        const embedder = createEmbedder(settings);
        const sample = await embedder.embed('connection verification probe');
        const registered = await ensureEmbeddingModelTable(db, {
          provider: embedder.provider,
          modelName: embedder.modelName,
          dimensions: sample.length,
          maxTokens: embedder.maxTokens,
          setActive: true,
        });
        res.json({
          ok: true,
          target: 'embedding',
          provider: embedder.provider,
          model: embedder.modelName,
          dimensions: sample.length,
          tableName: registered.table_name,
        });
        return;
      }

      const cfg =
        body.target === 'utilityLlm'
          ? settings.utilityLlm
          : body.target === 'visionLlm'
            ? settings.visionLlm
            : settings.llm;

      const result = await testLlmConnection(cfg);
      res.json({ ...result, target: body.target });
    } catch (err) {
      next(err);
    }
  });

  router.get('/embeddings/models', async (_req, res, next) => {
    try {
      const models = await listEmbeddingModels(db);
      res.json({ models });
    } catch (err) {
      next(err);
    }
  });

  router.get('/embeddings/status', async (_req, res, next) => {
    try {
      const status = await getReindexStatus(db);
      res.json({ ...status, isRunning: activeReindexInProgress });
    } catch (err) {
      next(err);
    }
  });

  router.post('/embeddings/reindex', async (_req, res, next) => {
    try {
      if (activeReindexInProgress) {
        const status = await getReindexStatus(db);
        res.json({ ...status, isRunning: true });
        return;
      }

      const settings = await getSettings(db);
      const embedder = createEmbedder(settings);
      let dims = embedder.expectedDimensions;
      if (!dims) {
        const probe = await embedder.embed('dimension probe');
        dims = probe.length;
      }

      const activeModel = await ensureEmbeddingModelTable(db, {
        provider: embedder.provider,
        modelName: embedder.modelName,
        dimensions: dims,
        maxTokens: embedder.maxTokens,
        setActive: true,
      });

      activeReindexInProgress = true;
      try {
        let processed = 0;
        while (true) {
          const count = await runReindexBatch(db, activeModel, embedder.embedMany, 50);
          processed += count;
          if (count === 0) break;
        }
        const status = await getReindexStatus(db);
        res.json({ ...status, processed, isRunning: false });
      } finally {
        activeReindexInProgress = false;
      }
    } catch (err) {
      activeReindexInProgress = false;
      next(err);
    }
  });

  return router;
}
