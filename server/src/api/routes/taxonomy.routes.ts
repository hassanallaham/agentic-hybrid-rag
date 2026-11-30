import { Router } from 'express';
import { z } from 'zod';
import type { DB } from '../../db/knex.ts';
import { getDocumentById } from '../../db/repositories/documentRepo.ts';
import {
  createCategory,
  deleteCategory,
  deleteTag,
  findOrCreateTag,
  getCategoryTreeWithCounts,
  listFlatCategoriesWithPaths,
  listTagsWithCounts,
  setDocumentTaxonomy,
  updateCategory,
} from '../../db/repositories/taxonomyRepo.ts';

export function createTaxonomyRouter(db: DB): Router {
  const router = Router();

  router.get('/categories/tree', async (_req, res, next) => {
    try {
      const [tree, flat] = await Promise.all([
        getCategoryTreeWithCounts(db),
        listFlatCategoriesWithPaths(db),
      ]);
      res.json({ tree, flat });
    } catch (err) {
      next(err);
    }
  });

  router.post('/categories', async (req, res, next) => {
    try {
      const body = z
        .object({
          name: z.string().min(1),
          parentId: z.number().int().positive().nullable().optional(),
        })
        .parse(req.body);

      const category = await createCategory(db, body.name, body.parentId ?? null);
      res.status(201).json(category);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/categories/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const body = z
        .object({
          name: z.string().min(1).optional(),
          parentId: z.number().int().positive().nullable().optional(),
        })
        .parse(req.body);

      const category = await updateCategory(db, id, body);
      res.json(category);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/categories/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const strategy = req.query.strategy === 'unassign' ? 'unassign' : 'reparent';
      await deleteCategory(db, id, strategy);
      res.json({ ok: true, id });
    } catch (err) {
      next(err);
    }
  });

  router.get('/tags', async (_req, res, next) => {
    try {
      const tags = await listTagsWithCounts(db);
      res.json({ tags });
    } catch (err) {
      next(err);
    }
  });

  router.post('/tags', async (req, res, next) => {
    try {
      const body = z.object({ name: z.string().min(1) }).parse(req.body);
      const tag = await findOrCreateTag(db, body.name);
      res.status(201).json(tag);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/tags/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      await deleteTag(db, id);
      res.json({ ok: true, id });
    } catch (err) {
      next(err);
    }
  });

  router.put('/documents/:id/taxonomy', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const existing = await getDocumentById(db, id);
      if (!existing) {
        res.status(404).json({ error: 'Document not found' });
        return;
      }

      const body = z
        .object({
          categoryId: z.number().int().positive().nullable().optional(),
          tagIds: z.array(z.number().int().positive()).optional(),
          tagNames: z.array(z.string()).optional(),
        })
        .parse(req.body);

      await setDocumentTaxonomy(db, id, {
        ...body,
        assignedBy: 'human',
      });

      const updated = await getDocumentById(db, id);
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
