import { Router } from 'express';
import { z } from 'zod';
import type { DB } from '../../db/knex.ts';
import {
  deleteConversation,
  getConversationWithMessages,
  listConversations,
} from '../../db/repositories/chatRepo.ts';
import { getSettings } from '../../db/repositories/settingsRepo.ts';
import { runAgenticRag } from '../../agent/rag.agent.ts';

export function createChatRouter(db: DB): Router {
  const router = Router();

  router.get('/conversations', async (_req, res, next) => {
    try {
      const conversations = await listConversations(db);
      res.json({ conversations });
    } catch (err) {
      next(err);
    }
  });

  router.get('/conversations/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const data = await getConversationWithMessages(db, id);
      if (!data) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/conversations/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      await deleteConversation(db, id);
      res.json({ ok: true, id });
    } catch (err) {
      next(err);
    }
  });

  router.post('/chat', async (req, res, next) => {
    try {
      const body = z
        .object({
          conversationId: z.number().int().positive().nullable().optional(),
          message: z.string().min(1),
          filters: z
            .object({
              categoryId: z.number().int().positive().nullable().optional(),
              tagIds: z.array(z.number().int().positive()).optional(),
              matchAllTags: z.boolean().optional(),
            })
            .optional(),
          options: z
            .object({
              useRerank: z.boolean().optional(),
              maxIterations: z.number().int().min(1).max(5).optional(),
            })
            .optional(),
        })
        .parse(req.body);

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const abortController = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      });

      const settings = await getSettings(db);

      await runAgenticRag({
        db,
        settings,
        conversationId: body.conversationId ?? null,
        question: body.message,
        filters: body.filters,
        options: body.options,
        signal: abortController.signal,
        emit: (evt) => {
          if (res.writableEnded) return;
          res.write(`event: ${evt.event}\n`);
          res.write(`data: ${JSON.stringify(evt.data)}\n\n`);
        },
      });

      if (!res.writableEnded) {
        res.end();
      }
    } catch (err) {
      console.error('[Chat Route Error]', err);
      if (!res.headersSent) {
        next(err);
      } else if (!res.writableEnded) {
        res.write(`event: error\n`);
        res.write(`data: ${JSON.stringify({ code: 'STREAM_ERROR', message: String(err) })}\n\n`);
        res.end();
      }
    }
  });

  return router;
}
