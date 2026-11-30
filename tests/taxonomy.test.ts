import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKnexInstance, type DB } from '../server/src/db/knex.ts';
import { ensureSchema } from '../server/src/db/schema.ts';
import {
  TaxonomyConflictError,
  createCategory,
  deleteCategory,
  getCategoryPath,
  getCategoryTreeWithCounts,
  updateCategory,
} from '../server/src/db/repositories/taxonomyRepo.ts';
import { listDocuments } from '../server/src/db/repositories/documentRepo.ts';
import { ingestPost } from '../server/src/ingestion/pipeline.ts';

describe('Branched Hierarchical Categories & Multi-Tags', () => {
  let db: DB;

  beforeEach(async () => {
    db = createKnexInstance(':memory:');
    await ensureSchema(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('prevents repeating a category name within the same ancestor-descendant branch while allowing separate branches', async () => {
    const eng = await createCategory(db, 'Engineering', null);
    const backend = await createCategory(db, 'Backend', eng.id);
    const qa = await createCategory(db, 'QA', null);

    // Same name in a different branch is allowed
    const qaTesting = await createCategory(db, 'Testing', qa.id);
    const engTesting = await createCategory(db, 'Testing', eng.id);
    expect(qaTesting.id).not.toBe(engTesting.id);

    // Repeating an ancestor name in the same branch must fail
    await expect(createCategory(db, 'Engineering', backend.id)).rejects.toThrow(
      TaxonomyConflictError,
    );
    await expect(createCategory(db, 'backend', backend.id)).rejects.toThrow(
      TaxonomyConflictError,
    );

    // Moving a parent under its own descendant must fail (cycle prevention)
    await expect(updateCategory(db, eng.id, { parentId: backend.id })).rejects.toThrow(
      TaxonomyConflictError,
    );

    // Renaming a parent to match a descendant in its branch must fail
    await expect(updateCategory(db, eng.id, { name: 'Testing' })).rejects.toThrow(
      TaxonomyConflictError,
    );

    expect(await getCategoryPath(db, backend.id)).toBe('Engineering > Backend');
  });

  it('filters documents recursively by parent category branch and ANY/ALL multi-tags', async () => {
    const eng = await createCategory(db, 'Engineering', null);
    const dbCat = await createCategory(db, 'Databases', eng.id);
    const sqliteCat = await createCategory(db, 'SQLite', dbCat.id);
    const design = await createCategory(db, 'Design', null);

    await ingestPost(db, {
      title: 'SQLite WAL Guide',
      markdownContent: 'SQLite uses WAL mode for high concurrency.',
      categoryId: sqliteCat.id,
      tagNames: ['sqlite', 'performance'],
    });

    await ingestPost(db, {
      title: 'Postgres Indexing',
      markdownContent: 'GIN and B-Tree indexes in Postgres.',
      categoryId: dbCat.id,
      tagNames: ['postgres', 'performance'],
    });

    await ingestPost(db, {
      title: 'Typography Systems',
      markdownContent: 'Tabular numerals for data grids.',
      categoryId: design.id,
      tagNames: ['ui', 'typography'],
    });

    // Filtering by top-level Engineering includes Databases and SQLite descendants
    const engDocs = await listDocuments(db, { categoryId: eng.id });
    expect(engDocs.total).toBe(2);

    // Category tree counts roll up recursively
    const tree = await getCategoryTreeWithCounts(db);
    const engNode = tree.find((n) => n.id === eng.id)!;
    expect(engNode.directCount).toBe(0);
    expect(engNode.totalCount).toBe(2);

    // Tag filtering (ANY vs ALL)
    const tags = await db('tags').select('id', 'name');
    const sqliteTag = tags.find((t: any) => t.name === 'sqlite')!;
    const perfTag = tags.find((t: any) => t.name === 'performance')!;

    const anyMatch = await listDocuments(db, {
      tagIds: [sqliteTag.id, perfTag.id],
      matchAllTags: false,
    });
    expect(anyMatch.total).toBe(2);

    const allMatch = await listDocuments(db, {
      tagIds: [sqliteTag.id, perfTag.id],
      matchAllTags: true,
    });
    expect(allMatch.total).toBe(1);
    expect(allMatch.documents[0].title).toBe('SQLite WAL Guide');

    // Reparenting delete preserves child category & documents under parent
    await deleteCategory(db, dbCat.id, 'reparent');
    expect(await getCategoryPath(db, sqliteCat.id)).toBe('Engineering > SQLite');
  });
});
