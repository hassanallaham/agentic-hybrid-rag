import { Router } from 'express';
import { z } from 'zod';
import type { DB } from '../../db/knex.ts';
import { getSettings } from '../../db/repositories/settingsRepo.ts';
import { classifyDocumentWithAgent } from '../../agent/classifier.agent.ts';
import { AGENT_TOOL_SCHEMAS, executeAgentTool } from '../../agent/tools.registry.ts';

export function createAgentRouter(db: DB): Router {
  const router = Router();

  router.post('/agent/classify/:documentId', async (req, res, next) => {
    try {
      const documentId = Number(req.params.documentId);
      const body = z
        .object({
          apply: z.boolean().optional(),
        })
        .parse(req.body ?? {});

      const settings = await getSettings(db);
      const outcome = await classifyDocumentWithAgent(db, settings, documentId, {
        apply: body.apply ?? true,
      });

      res.json(outcome);
    } catch (err) {
      next(err);
    }
  });

  router.get('/agent/tools/schema', (_req, res) => {
    res.json({ tools: AGENT_TOOL_SCHEMAS });
  });

  router.post('/agent/tools/execute', async (req, res, next) => {
    try {
      const body = z
        .object({
          tool: z.string().min(1),
          arguments: z.record(z.string(), z.unknown()).default({}),
        })
        .parse(req.body);

      const result = await executeAgentTool(db, body.tool, body.arguments);
      res.json({ tool: body.tool, result });
    } catch (err) {
      next(err);
    }
  });

  router.post('/agent/tools/search', async (req, res, next) => {
    try {
      const result = await executeAgentTool(db, 'search_knowledge_base', req.body);
      res.json({ results: result });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
