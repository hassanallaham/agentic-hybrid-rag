import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';

export interface ParsedDocument {
  title: string;
  sourceType: 'post' | 'pdf' | 'html' | 'image' | 'md' | 'txt' | 'code';
  markdownContent: string;
  frontmatter: Record<string, any> | null;
}

export async function parseMarkdownBuffer(
  buffer: Buffer,
  filename: string,
): Promise<ParsedDocument> {
  const raw = buffer.toString('utf8').replace(/\r\n/g, '\n');
  const parsed = matter(raw);
  const frontmatter =
    parsed.data && Object.keys(parsed.data).length > 0 ? parsed.data : null;

  const baseTitle = path.basename(filename, path.extname(filename));
  const title =
    typeof frontmatter?.title === 'string' && frontmatter.title.trim()
      ? frontmatter.title.trim()
      : baseTitle;

  const markdownContent = parsed.content.replace(/\r\n/g, '\n').trim();

  return {
    title,
    sourceType: 'md',
    markdownContent: markdownContent || raw.trim(),
    frontmatter,
  };
}

export async function parseMarkdownFile(filePath: string, originalName?: string): Promise<ParsedDocument> {
  const buf = await fs.readFile(filePath);
  return parseMarkdownBuffer(buf, originalName ?? filePath);
}
