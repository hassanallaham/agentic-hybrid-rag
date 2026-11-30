import { Router } from 'express';
import { z } from 'zod';
import type { DB } from '../../db/knex.ts';
import {
  deleteDocument,
  getDocumentById,
  getDocumentLines,
  listDocuments,
} from '../../db/repositories/documentRepo.ts';
import {
  ingestPost,
  ingestUploadedFile,
  ingestWebUrl,
} from '../../ingestion/pipeline.ts';
import { createUploadMiddleware } from '../middlewares/upload.middleware.ts';

export function createDocumentsRouter(db: DB, uploadsDir: string): Router {
  const router = Router();
  const upload = createUploadMiddleware(uploadsDir);

  router.get('/documents', async (req, res, next) => {
    try {
      const categoryId = req.query.categoryId ? Number(req.query.categoryId) : null;
      const rawTagIds = req.query.tagIds;
      const tagIds = Array.isArray(rawTagIds)
        ? rawTagIds.map(Number)
        : typeof rawTagIds === 'string' && rawTagIds.trim()
          ? rawTagIds.split(',').map(Number)
          : [];

      const result = await listDocuments(db, {
        categoryId: Number.isFinite(categoryId) ? categoryId : null,
        tagIds: tagIds.filter(Number.isFinite),
        matchAllTags: req.query.matchAllTags === 'true',
        sourceType: typeof req.query.sourceType === 'string' ? req.query.sourceType : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        limit: req.query.limit ? Number(req.query.limit) : 50,
        offset: req.query.offset ? Number(req.query.offset) : 0,
      });

      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/documents/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const doc = await getDocumentById(db, id);
      if (!doc) {
        res.status(404).json({ error: 'Document not found' });
        return;
      }
      res.json(doc);
    } catch (err) {
      next(err);
    }
  });

  router.get('/documents/:id/lines', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const start = req.query.start ? Number(req.query.start) : undefined;
      const end = req.query.end ? Number(req.query.end) : undefined;
      const data = await getDocumentLines(db, id, start, end);
      if (!data) {
        res.status(404).json({ error: 'Document not found' });
        return;
      }
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.post('/documents/upload', upload.array('files', 10), async (req, res, next) => {
    try {
      const files = (req.files as Express.Multer.File[]) ?? [];
      if (files.length === 0) {
        res.status(400).json({ error: 'No files uploaded' });
        return;
      }

      const categoryId =
        req.body.categoryId !== undefined && req.body.categoryId !== '' && req.body.categoryId !== 'null'
          ? Number(req.body.categoryId)
          : null;

      let tagNames: string[] = [];
      if (typeof req.body.tags === 'string' && req.body.tags.trim()) {
        try {
          const parsed = JSON.parse(req.body.tags);
          if (Array.isArray(parsed)) tagNames = parsed.map(String);
        } catch {
          tagNames = req.body.tags
            .split(',')
            .map((s: string) => s.trim())
            .filter(Boolean);
        }
      }

      const pdfTier = ['auto', 'text', 'vision', 'ocr'].includes(req.body.pdfTier)
        ? (req.body.pdfTier as 'auto' | 'text' | 'vision' | 'ocr')
        : undefined;
      const autoClassify =
        req.body.autoClassify === 'true'
          ? true
          : req.body.autoClassify === 'false'
            ? false
            : undefined;

      const ingested = [];
      for (const f of files) {
        const doc = await ingestUploadedFile(
          db,
          {
            path: f.path,
            originalname: f.originalname,
            mimetype: f.mimetype,
          },
          {
            title: files.length === 1 && req.body.title ? String(req.body.title) : undefined,
            categoryId: Number.isFinite(categoryId) ? categoryId : null,
            tagNames,
            pdfTier,
            autoClassify,
          },
        );
        ingested.push(doc);
      }

      res.status(201).json({ documents: ingested });
    } catch (err) {
      next(err);
    }
  });

  router.post('/documents/url', async (req, res, next) => {
    try {
      const body = z
        .object({
          url: z.string().url(),
          title: z.string().optional(),
          categoryId: z.number().int().positive().nullable().optional(),
          tagIds: z.array(z.number().int().positive()).optional(),
          tagNames: z.array(z.string()).optional(),
          autoClassify: z.boolean().optional(),
        })
        .parse(req.body);

      const doc = await ingestWebUrl(db, body);
      res.status(201).json(doc);
    } catch (err) {
      next(err);
    }
  });

  router.post('/posts', async (req, res, next) => {
    try {
      const body = z
        .object({
          title: z.string().min(1),
          markdownContent: z.string().min(1),
          categoryId: z.number().int().positive().nullable().optional(),
          tagIds: z.array(z.number().int().positive()).optional(),
          tagNames: z.array(z.string()).optional(),
          autoClassify: z.boolean().optional(),
        })
        .parse(req.body);

      const doc = await ingestPost(db, body);
      res.status(201).json(doc);
    } catch (err) {
      next(err);
    }
  });

  router.put('/posts/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const existing = await getDocumentById(db, id);
      if (!existing) {
        res.status(404).json({ error: 'Post not found' });
        return;
      }

      const body = z
        .object({
          title: z.string().min(1),
          markdownContent: z.string().min(1),
          categoryId: z.number().int().positive().nullable().optional(),
          tagIds: z.array(z.number().int().positive()).optional(),
          tagNames: z.array(z.string()).optional(),
          autoClassify: z.boolean().optional(),
        })
        .parse(req.body);

      const doc = await ingestPost(db, { ...body, id });
      res.json(doc);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/documents/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const removed = await deleteDocument(db, id, uploadsDir);
      if (!removed) {
        res.status(404).json({ error: 'Document not found' });
        return;
      }
      res.json({ ok: true, id });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
