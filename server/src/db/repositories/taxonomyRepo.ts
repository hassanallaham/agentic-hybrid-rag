import type { DB } from '../knex.ts';

export class TaxonomyConflictError extends Error {
  statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = 'TaxonomyConflictError';
  }
}

export class TaxonomyNotFoundError extends Error {
  statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = 'TaxonomyNotFoundError';
  }
}

export interface CategoryRow {
  id: number;
  name: string;
  parent_id: number | null;
  created_at: string;
}

export interface CategoryTreeNode extends CategoryRow {
  path: string;
  directCount: number;
  totalCount: number;
  children: CategoryTreeNode[];
}

export interface TagRow {
  id: number;
  name: string;
  created_at: string;
  documentCount?: number;
}

function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

/**
 * Enforces:
 * 1. Non-empty name.
 * 2. Parent exists (if provided) and cannot be self or a descendant (no cycles).
 * 3. Category name cannot be repeated anywhere in its own ancestor-descendant branch.
 * 4. Sibling names under the same parent_id must be unique (case-insensitive).
 */
async function validateCategoryPlacement(
  db: DB,
  rawName: string,
  parentId: number | null,
  excludeCategoryId?: number,
): Promise<string> {
  const name = normalizeName(rawName);
  if (!name) {
    throw new Error('Category name cannot be empty.');
  }
  const lowerName = name.toLowerCase();

  if (parentId !== null) {
    if (excludeCategoryId !== undefined && parentId === excludeCategoryId) {
      throw new TaxonomyConflictError('A category cannot be its own parent.');
    }

    const parent = (await db('categories').where({ id: parentId }).first()) as
      | CategoryRow
      | undefined;
    if (!parent) {
      throw new TaxonomyNotFoundError(`Parent category ${parentId} not found.`);
    }

    // Check all ancestors upward from parentId
    const ancestors = (await db.raw(
      `
      WITH RECURSIVE anc(id, name, parent_id) AS (
        SELECT id, name, parent_id FROM categories WHERE id = ?
        UNION ALL
        SELECT c.id, c.name, c.parent_id FROM categories c
        INNER JOIN anc a ON c.id = a.parent_id
      )
      SELECT id, name FROM anc;
      `,
      [parentId],
    )) as Array<{ id: number; name: string }>;

    for (const anc of ancestors) {
      if (excludeCategoryId !== undefined && anc.id === excludeCategoryId) {
        throw new TaxonomyConflictError(
          'Moving this category under its own descendant would create a cycle.',
        );
      }
      if (anc.name.toLowerCase() === lowerName) {
        throw new TaxonomyConflictError(
          `Category "${name}" cannot be repeated inside its own branch (conflicts with ancestor "${anc.name}").`,
        );
      }
    }
  }

  // If editing/moving an existing category, check all of its descendants downward as well
  if (excludeCategoryId !== undefined) {
    const descendants = (await db.raw(
      `
      WITH RECURSIVE desc_tree(id, name, parent_id) AS (
        SELECT id, name, parent_id FROM categories WHERE parent_id = ?
        UNION ALL
        SELECT c.id, c.name, c.parent_id FROM categories c
        INNER JOIN desc_tree dt ON c.parent_id = dt.id
      )
      SELECT id, name FROM desc_tree;
      `,
      [excludeCategoryId],
    )) as Array<{ id: number; name: string }>;

    for (const d of descendants) {
      if (d.name.toLowerCase() === lowerName) {
        throw new TaxonomyConflictError(
          `Category "${name}" cannot be repeated inside its own branch (conflicts with descendant "${d.name}").`,
        );
      }
    }
  }

  // Sibling uniqueness under same parent_id
  const siblingQuery = db('categories').whereRaw('LOWER(name) = ?', [lowerName]);
  if (parentId === null) {
    siblingQuery.whereNull('parent_id');
  } else {
    siblingQuery.where({ parent_id: parentId });
  }
  if (excludeCategoryId !== undefined) {
    siblingQuery.whereNot({ id: excludeCategoryId });
  }
  const duplicateSibling = await siblingQuery.first();
  if (duplicateSibling) {
    throw new TaxonomyConflictError(
      `A sibling category named "${name}" already exists at this level.`,
    );
  }

  return name;
}

export async function createCategory(
  db: DB,
  name: string,
  parentId: number | null = null,
): Promise<CategoryRow> {
  const cleanName = await validateCategoryPlacement(db, name, parentId);
  const [id] = await db('categories').insert({
    name: cleanName,
    parent_id: parentId,
  });
  return (await db('categories').where({ id }).first()) as CategoryRow;
}

export async function updateCategory(
  db: DB,
  id: number,
  updates: { name?: string; parentId?: number | null },
): Promise<CategoryRow> {
  const existing = (await db('categories').where({ id }).first()) as CategoryRow | undefined;
  if (!existing) {
    throw new TaxonomyNotFoundError(`Category ${id} not found.`);
  }

  const nextName = updates.name !== undefined ? updates.name : existing.name;
  const nextParentId = updates.parentId !== undefined ? updates.parentId : existing.parent_id;

  const cleanName = await validateCategoryPlacement(db, nextName, nextParentId, id);

  await db('categories').where({ id }).update({
    name: cleanName,
    parent_id: nextParentId,
  });

  return (await db('categories').where({ id }).first()) as CategoryRow;
}

export async function deleteCategory(
  db: DB,
  id: number,
  strategy: 'reparent' | 'unassign' = 'reparent',
): Promise<void> {
  const existing = (await db('categories').where({ id }).first()) as CategoryRow | undefined;
  if (!existing) {
    throw new TaxonomyNotFoundError(`Category ${id} not found.`);
  }

  await db.transaction(async (trx) => {
    if (strategy === 'reparent') {
      // Check if reparenting children into existing.parent_id would cause sibling name collision
      const children = (await trx('categories').where({ parent_id: id })) as CategoryRow[];
      for (const child of children) {
        const collision = await trx('categories')
          .whereRaw('LOWER(name) = ?', [child.name.toLowerCase()])
          .modify((qb) => {
            if (existing.parent_id === null) qb.whereNull('parent_id');
            else qb.where({ parent_id: existing.parent_id });
          })
          .whereNot({ id: child.id })
          .first();
        if (collision) {
          await trx('categories').where({ id: child.id }).update({ parent_id: null });
        } else {
          await trx('categories')
            .where({ id: child.id })
            .update({ parent_id: existing.parent_id });
        }
      }
      await trx('documents')
        .where({ category_id: id })
        .update({ category_id: existing.parent_id });
    } else {
      await trx('categories').where({ parent_id: id }).update({ parent_id: null });
      await trx('documents').where({ category_id: id }).update({ category_id: null });
    }

    await trx('categories').where({ id }).delete();
  });
}

export async function getCategoryPath(db: DB, categoryId: number | null): Promise<string> {
  if (categoryId === null || categoryId === undefined) return '';
  const rows = (await db.raw(
    `
    WITH RECURSIVE anc(id, name, parent_id, depth) AS (
      SELECT id, name, parent_id, 0 FROM categories WHERE id = ?
      UNION ALL
      SELECT c.id, c.name, c.parent_id, a.depth + 1 FROM categories c
      INNER JOIN anc a ON c.id = a.parent_id
    )
    SELECT name FROM anc ORDER BY depth DESC;
    `,
    [categoryId],
  )) as Array<{ name: string }>;

  return rows.map((r) => r.name).join(' > ');
}

export async function getCategoryTreeWithCounts(db: DB): Promise<CategoryTreeNode[]> {
  const categories = (await db('categories').orderBy('name', 'asc')) as CategoryRow[];
  const docCounts = (await db('documents')
    .select('category_id')
    .count<{ category_id: number | null; count: number }[]>('id as count')
    .whereNotNull('category_id')
    .groupBy('category_id')) as Array<{ category_id: number; count: number }>;

  const countMap = new Map<number, number>();
  for (const row of docCounts) {
    countMap.set(row.category_id, Number(row.count));
  }

  const nodeMap = new Map<number, CategoryTreeNode>();
  for (const c of categories) {
    nodeMap.set(c.id, {
      ...c,
      path: c.name,
      directCount: countMap.get(c.id) ?? 0,
      totalCount: countMap.get(c.id) ?? 0,
      children: [],
    });
  }

  const roots: CategoryTreeNode[] = [];
  for (const node of nodeMap.values()) {
    if (node.parent_id !== null && nodeMap.has(node.parent_id)) {
      nodeMap.get(node.parent_id)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const computeMeta = (node: CategoryTreeNode, prefix: string): number => {
    node.path = prefix ? `${prefix} > ${node.name}` : node.name;
    let total = node.directCount;
    for (const child of node.children) {
      total += computeMeta(child, node.path);
    }
    node.totalCount = total;
    return total;
  };

  for (const root of roots) {
    computeMeta(root, '');
  }

  return roots;
}

export async function listFlatCategoriesWithPaths(
  db: DB,
): Promise<Array<{ id: number; name: string; parent_id: number | null; path: string }>> {
  const tree = await getCategoryTreeWithCounts(db);
  const flat: Array<{ id: number; name: string; parent_id: number | null; path: string }> = [];
  const walk = (nodes: CategoryTreeNode[]) => {
    for (const n of nodes) {
      flat.push({ id: n.id, name: n.name, parent_id: n.parent_id, path: n.path });
      walk(n.children);
    }
  };
  walk(tree);
  return flat;
}

export async function listTagsWithCounts(db: DB): Promise<TagRow[]> {
  const rows = (await db('tags as t')
    .leftJoin('document_tags as dt', 't.id', 'dt.tag_id')
    .select('t.id', 't.name', 't.created_at')
    .count('dt.document_id as documentCount')
    .groupBy('t.id')
    .orderBy('t.name', 'asc')) as unknown as Array<TagRow & { documentCount: number | string }>;

  return rows.map((r) => ({
    ...r,
    documentCount: Number(r.documentCount || 0),
  }));
}

export async function findOrCreateTag(db: DB, rawName: string): Promise<TagRow> {
  const clean = normalizeName(rawName).toLowerCase();
  if (!clean) throw new Error('Tag name cannot be empty.');

  const existing = (await db('tags').where({ name: clean }).first()) as TagRow | undefined;
  if (existing) return existing;

  const [id] = await db('tags').insert({ name: clean });
  return (await db('tags').where({ id }).first()) as TagRow;
}

export async function findOrCreateTags(db: DB, names: string[]): Promise<TagRow[]> {
  const uniqueNames = Array.from(
    new Set(names.map((n) => normalizeName(n).toLowerCase()).filter(Boolean)),
  );
  const results: TagRow[] = [];
  for (const n of uniqueNames) {
    results.push(await findOrCreateTag(db, n));
  }
  return results;
}

export async function deleteTag(db: DB, id: number): Promise<void> {
  await db('tags').where({ id }).delete();
}

export async function setDocumentTaxonomy(
  db: DB,
  documentId: number,
  opts: {
    categoryId?: number | null;
    tagIds?: number[];
    tagNames?: string[];
    assignedBy?: 'human' | 'agent';
  },
): Promise<void> {
  const assignedBy = opts.assignedBy ?? 'human';

  await db.transaction(async (trx) => {
    if (opts.categoryId !== undefined) {
      if (opts.categoryId !== null) {
        const exists = await trx('categories').where({ id: opts.categoryId }).first();
        if (!exists) {
          throw new TaxonomyNotFoundError(`Category ${opts.categoryId} not found.`);
        }
      }
      await trx('documents')
        .where({ id: documentId })
        .update({ category_id: opts.categoryId, updated_at: trx.fn.now() });
    }

    if (opts.tagIds !== undefined || opts.tagNames !== undefined) {
      const targetTagIds = new Set<number>(opts.tagIds ?? []);

      if (opts.tagNames && opts.tagNames.length > 0) {
        const cleanNames = Array.from(
          new Set(opts.tagNames.map((n) => normalizeName(n).toLowerCase()).filter(Boolean)),
        );
        for (const name of cleanNames) {
          let row = (await trx('tags').where({ name }).first()) as TagRow | undefined;
          if (!row) {
            const [newId] = await trx('tags').insert({ name });
            row = { id: newId, name, created_at: new Date().toISOString() };
          }
          targetTagIds.add(row.id);
        }
      }

      await trx('document_tags').where({ document_id: documentId }).delete();

      for (const tagId of targetTagIds) {
        await trx('document_tags').insert({
          document_id: documentId,
          tag_id: tagId,
          assigned_by: assignedBy,
        });
      }
    }
  });
}
