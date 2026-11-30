import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/src/app.ts';
import { createKnexInstance, type DB } from '../server/src/db/knex.ts';
import { ensureSchema } from '../server/src/db/schema.ts';
import { parseMarkdownBuffer } from '../server/src/ingestion/parsers/markdown.parser.ts';
import { parseHtmlString } from '../server/src/ingestion/parsers/web.parser.ts';
import { assertSafeExternalUrl } from '../server/src/utils/ssrfGuard.ts';

describe('Ingestion Parsers, Multer Uploads & SSRF Guard', () => {
  let db: DB;
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rag-ingest-test-'));
    db = createKnexInstance(path.join(tempDir, 'test.sqlite'));
    await ensureSchema(db);
  });

  afterEach(async () => {
    await db.destroy();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('extracts YAML frontmatter from Markdown via gray-matter', async () => {
    const md = [
      '---',
      'title: Custom Frontmatter Title',
      'tags: [rag, markdown]',
      '---',
      '# Heading One',
      'Body content on line 2.',
    ].join('\n');

    const parsed = await parseMarkdownBuffer(Buffer.from(md, 'utf8'), 'notes.md');
    expect(parsed.title).toBe('Custom Frontmatter Title');
    expect(parsed.frontmatter?.tags).toEqual(['rag', 'markdown']);
    expect(parsed.markdownContent).toContain('# Heading One');
  });

  it('extracts clean article Markdown from HTML using Readability + Turndown GFM', () => {
    const html = `
      <!doctype html>
      <html>
        <head><title>Article Title</title></head>
        <body>
          <nav><a href="/">Home</a><a href="/pricing">Pricing</a></nav>
          <main>
            <article>
              <h1>Understanding Hybrid Retrieval</h1>
              <p>Hybrid search combines <strong>dense vectors</strong> with sparse BM25 lexical scoring.</p>
              <table>
                <thead><tr><th>Method</th><th>Strength</th></tr></thead>
                <tbody><tr><td>FTS5</td><td>Exact match</td></tr></tbody>
              </table>
            </article>
          </main>
          <footer>Copyright 2026</footer>
        </body>
      </html>
    `;

    const parsed = parseHtmlString(html, { url: 'https://docs.example.com/rag' });
    expect(parsed.title).toBe('Article Title');
    expect(parsed.markdownContent).toContain('Hybrid search combines');
    expect(parsed.markdownContent).toContain('FTS5');
    expect(parsed.markdownContent).toContain('Exact match');
  });

  it('blocks private, loopback, and metadata URLs in SSRF guard', async () => {
    await expect(assertSafeExternalUrl('http://127.0.0.1:8080/secret')).rejects.toThrow();
    await expect(assertSafeExternalUrl('http://localhost:3000/api/settings')).rejects.toThrow();
    await expect(assertSafeExternalUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow();
    await expect(assertSafeExternalUrl('file:///etc/passwd')).rejects.toThrow();
  });

  it('handles Multer file upload, post creation/update, line-slice retrieval, and deletion via Express API', async () => {
    const uploadsDir = path.join(tempDir, 'uploads');
    const app = createApp({ db, uploadsDir });

    // 1. Upload Markdown file via Multer
    const uploadResp = await request(app)
      .post('/api/documents/upload')
      .field('tags', 'architecture,local')
      .attach(
        'files',
        Buffer.from('# Multer Doc\nLine two content.\nLine three details.\n', 'utf8'),
        'multer-sample.md',
      );

    expect(uploadResp.status).toBe(201);
    const uploadedDoc = uploadResp.body.documents[0];
    expect(uploadedDoc.title).toBe('multer-sample');
    expect(uploadedDoc.file_path).toContain(uploadsDir);
    expect(uploadedDoc.chunk_count).toBeGreaterThanOrEqual(1);
    expect(uploadedDoc.tags.map((t: any) => t.name)).toEqual(['architecture', 'local']);

    // Verify file exists on disk under YYYY/MM/
    const stat = await fs.stat(uploadedDoc.file_path);
    expect(stat.isFile()).toBe(true);

    // 2. Read exact lines slice
    const linesResp = await request(app).get(`/api/documents/${uploadedDoc.id}/lines?start=2&end=3`);
    expect(linesResp.status).toBe(200);
    expect(linesResp.body.lines).toEqual([
      { lineNumber: 2, text: 'Line two content.' },
      { lineNumber: 3, text: 'Line three details.' },
    ]);

    // 3. Delete uploaded document removes DB row and local file
    const delResp = await request(app).delete(`/api/documents/${uploadedDoc.id}`);
    expect(delResp.status).toBe(200);
    await expect(fs.stat(uploadedDoc.file_path)).rejects.toThrow();

    // 4. Create and update a User Post
    const postResp = await request(app)
      .post('/api/posts')
      .send({
        title: 'Engineering Log',
        markdownContent: '# Day 1\nConfigured SQLite WAL mode.',
        tagNames: ['logs'],
      });
    expect(postResp.status).toBe(201);
    const postId = postResp.body.id;

    const updateResp = await request(app)
      .put(`/api/posts/${postId}`)
      .send({
        title: 'Engineering Log v2',
        markdownContent: '# Day 1\nConfigured SQLite WAL mode and FTS5.',
      });
    expect(updateResp.status).toBe(200);
    expect(updateResp.body.title).toBe('Engineering Log v2');
  });
});
