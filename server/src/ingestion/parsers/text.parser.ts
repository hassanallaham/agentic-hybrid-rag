import fs from 'node:fs/promises';
import path from 'node:path';
import type { ParsedDocument } from './markdown.parser.ts';

const CODE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.sql', '.json', '.yaml', '.yml', '.css', '.sh',
  '.go', '.rs', '.java', '.c', '.cpp', '.h',
]);

export function parseTextBuffer(buffer: Buffer, filename: string): ParsedDocument {
  const ext = path.extname(filename).toLowerCase();
  const baseTitle = path.basename(filename);
  const content = buffer.toString('utf8').replace(/\r\n/g, '\n');
  const isCode = CODE_EXTENSIONS.has(ext);

  return {
    title: baseTitle,
    sourceType: isCode ? 'code' : 'txt',
    markdownContent: content,
    frontmatter: isCode ? { language: ext.slice(1) } : null,
  };
}

export async function parseTextFile(filePath: string, originalName?: string): Promise<ParsedDocument> {
  const buf = await fs.readFile(filePath);
  return parseTextBuffer(buf, originalName ?? filePath);
}
