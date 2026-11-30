import { describe, expect, it } from 'vitest';
import { chunkMarkdown } from '../server/src/ingestion/chunkers/markdown.chunker.ts';
import { chunkCodeOrText } from '../server/src/ingestion/chunkers/code.chunker.ts';
import { countTokens } from '../server/src/ingestion/chunkers/tokenizer.ts';

describe('Structure-Aware Line-Indexed Chunkers', () => {
  it('maps 1-based startLine and endLine accurately to source markdown lines', () => {
    const markdown = [
      '# System Architecture',
      '',
      'Introduction paragraph describing the local-first RAG storage engine.',
      '',
      '## Database Engine',
      'We use SQLite with WAL mode enabled for concurrent reads and writes.',
      '',
      '```ts',
      'const db = openDatabase("./data/app.sqlite");',
      'db.pragma("journal_mode = WAL");',
      '```',
    ].join('\n');

    const lines = markdown.split('\n');
    const chunks = chunkMarkdown(markdown, {
      documentTitle: 'Architecture',
      categoryPath: 'Engineering > Database',
      maxTokens: 512,
      overlapTokens: 32,
    });

    expect(chunks.length).toBeGreaterThanOrEqual(2);

    for (const chunk of chunks) {
      expect(chunk.startLine).toBeGreaterThanOrEqual(1);
      expect(chunk.endLine).toBeGreaterThanOrEqual(chunk.startLine);
      expect(chunk.endLine).toBeLessThanOrEqual(lines.length);
      expect(chunk.tokenCount).toBeLessThanOrEqual(512);
      expect(chunk.contextualContent).toContain('[Document: Architecture | Category: Engineering > Database');

      const sliced = lines.slice(chunk.startLine - 1, chunk.endLine).join('\n');
      expect(chunk.content).toBe(sliced);
    }

    const codeChunk = chunks.find((c) => c.content.includes('journal_mode = WAL'));
    expect(codeChunk).toBeDefined();
    expect(codeChunk!.headingPath).toBe('System Architecture > Database Engine');
  });

  it('repeats Markdown table headers when splitting an oversized table', () => {
    const header = '| ID | Service | Description |';
    const sep = '| --- | --- | --- |';
    const rows = Array.from({ length: 35 }, (_, idx) => {
      return `| ${idx + 1} | svc-${idx + 1} | Detailed configuration parameter value alpha-${idx + 1} for cluster node |`;
    });

    const markdown = ['# Service Matrix', '', header, sep, ...rows].join('\n');
    const chunks = chunkMarkdown(markdown, {
      documentTitle: 'Matrix',
      maxTokens: 160,
      overlapTokens: 16,
      safetyBuffer: 16,
    });

    const tableChunks = chunks.filter((c) => c.content.includes('| svc-'));
    expect(tableChunks.length).toBeGreaterThan(1);

    for (const tc of tableChunks) {
      expect(tc.content).toContain(header);
      expect(tc.content).toContain(sep);
      expect(countTokens(tc.contextualContent)).toBeLessThanOrEqual(160);
    }
  });

  it('chunks source code with exact line boundaries and strict token limits', () => {
    const code = Array.from({ length: 40 }, (_, i) => {
      return `export function handler${i}(input: string): string {\n  return input.trim() + "_${i}";\n}\n`;
    }).join('\n');

    const lines = code.split('\n');
    const chunks = chunkCodeOrText(code, {
      documentTitle: 'handlers.ts',
      maxTokens: 140,
      overlapTokens: 20,
    });

    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      expect(chunk.tokenCount).toBeLessThanOrEqual(140);
      const exactSlice = lines.slice(chunk.startLine - 1, chunk.endLine).join('\n');
      expect(chunk.content).toBe(exactSlice);
    }
  });
});
