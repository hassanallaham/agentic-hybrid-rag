import type { DB } from './knex.ts';

export async function ensureSchema(db: DB): Promise<void> {
  const hasCategories = await db.schema.hasTable('categories');
  if (!hasCategories) {
    await db.schema.createTable('categories', (t) => {
      t.increments('id').primary();
      t.string('name').notNullable();
      t.integer('parent_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('categories')
        .onDelete('SET NULL');
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.index(['parent_id']);
    });
  }

  const hasTags = await db.schema.hasTable('tags');
  if (!hasTags) {
    await db.schema.createTable('tags', (t) => {
      t.increments('id').primary();
      t.string('name').notNullable().unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
    });
  }

  const hasDocuments = await db.schema.hasTable('documents');
  if (!hasDocuments) {
    await db.schema.createTable('documents', (t) => {
      t.increments('id').primary();
      t.string('title').notNullable();
      t.string('source_type').notNullable(); // 'post' | 'pdf' | 'html' | 'image' | 'md' | 'txt' | 'code'
      t.string('file_path').nullable();
      t.string('source_url').nullable();
      t.string('mime_type').nullable();
      t.string('sha256').nullable();
      t.text('markdown_content').notNullable();
      t.text('frontmatter_json').nullable();
      t.integer('category_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('categories')
        .onDelete('SET NULL');
      t.string('status').notNullable().defaultTo('ready'); // 'pending' | 'processing' | 'ready' | 'failed'
      t.text('error_message').nullable();
      t.text('ai_classification_json').nullable();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('updated_at').defaultTo(db.fn.now());
      t.index(['category_id']);
      t.index(['sha256']);
      t.index(['status']);
    });
  }

  const hasDocTags = await db.schema.hasTable('document_tags');
  if (!hasDocTags) {
    await db.schema.createTable('document_tags', (t) => {
      t.integer('document_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('documents')
        .onDelete('CASCADE');
      t.integer('tag_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('tags')
        .onDelete('CASCADE');
      t.string('assigned_by').notNullable().defaultTo('human'); // 'human' | 'agent'
      t.primary(['document_id', 'tag_id']);
      t.index(['tag_id', 'document_id']);
    });
  }

  const hasChunks = await db.schema.hasTable('chunks');
  if (!hasChunks) {
    await db.schema.createTable('chunks', (t) => {
      t.increments('id').primary();
      t.integer('document_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('documents')
        .onDelete('CASCADE');
      t.integer('chunk_index').notNullable();
      t.string('heading_path').notNullable().defaultTo('');
      t.text('content').notNullable();
      t.text('contextual_content').notNullable();
      t.integer('start_line').notNullable();
      t.integer('end_line').notNullable();
      t.integer('token_count').notNullable();
      t.index(['document_id']);
    });

    await db.raw(`
      CREATE VIRTUAL TABLE IF NOT EXISTS fts_chunks USING fts5(
        contextual_content,
        content='chunks',
        content_rowid='id',
        tokenize='porter unicode61'
      );
    `);

    await db.raw(`
      CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
        INSERT INTO fts_chunks(rowid, contextual_content)
        VALUES (new.id, new.contextual_content);
      END;
    `);

    await db.raw(`
      CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
        INSERT INTO fts_chunks(fts_chunks, rowid, contextual_content)
        VALUES ('delete', old.id, old.contextual_content);
      END;
    `);

    await db.raw(`
      CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE ON chunks BEGIN
        INSERT INTO fts_chunks(fts_chunks, rowid, contextual_content)
        VALUES ('delete', old.id, old.contextual_content);
        INSERT INTO fts_chunks(rowid, contextual_content)
        VALUES (new.id, new.contextual_content);
      END;
    `);
  }

  const hasEmbeddingModels = await db.schema.hasTable('embedding_models');
  if (!hasEmbeddingModels) {
    await db.schema.createTable('embedding_models', (t) => {
      t.increments('id').primary();
      t.string('provider').notNullable();
      t.string('model_name').notNullable();
      t.integer('dimensions').notNullable();
      t.integer('max_tokens').notNullable().defaultTo(512);
      t.string('table_name').notNullable().unique();
      t.boolean('is_active').notNullable().defaultTo(false);
      t.unique(['provider', 'model_name']);
    });
  }

  const hasSettings = await db.schema.hasTable('settings');
  if (!hasSettings) {
    await db.schema.createTable('settings', (t) => {
      t.string('key').primary();
      t.text('value_json').notNullable();
      t.timestamp('updated_at').defaultTo(db.fn.now());
    });
  }

  const hasConversations = await db.schema.hasTable('conversations');
  if (!hasConversations) {
    await db.schema.createTable('conversations', (t) => {
      t.increments('id').primary();
      t.string('title').notNullable();
      t.integer('filter_category_id').unsigned().nullable();
      t.text('filter_tag_ids_json').nullable();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('updated_at').defaultTo(db.fn.now());
    });
  }

  const hasMessages = await db.schema.hasTable('messages');
  if (!hasMessages) {
    await db.schema.createTable('messages', (t) => {
      t.increments('id').primary();
      t.integer('conversation_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('conversations')
        .onDelete('CASCADE');
      t.string('role').notNullable(); // 'user' | 'assistant'
      t.text('content').notNullable();
      t.text('citations_json').nullable();
      t.text('agent_trace_json').nullable();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.index(['conversation_id']);
    });
  }

  const hasJobs = await db.schema.hasTable('ingestion_jobs');
  if (!hasJobs) {
    await db.schema.createTable('ingestion_jobs', (t) => {
      t.increments('id').primary();
      t.string('job_type').notNullable(); // 'ingest' | 'reindex'
      t.integer('target_id').nullable();
      t.string('status').notNullable().defaultTo('pending');
      t.integer('progress_pct').notNullable().defaultTo(0);
      t.text('detail').nullable();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('updated_at').defaultTo(db.fn.now());
    });
  }
}
