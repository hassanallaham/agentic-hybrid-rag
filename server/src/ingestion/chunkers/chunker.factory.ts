import { chunkMarkdown, type ChunkOptions, type MarkdownChunk } from './markdown.chunker.ts';
import { chunkCodeOrText } from './code.chunker.ts';

export function chunkDocument(
  sourceType: string,
  markdownContent: string,
  options: ChunkOptions,
): MarkdownChunk[] {
  if (sourceType === 'code' || sourceType === 'txt') {
    // If plain text/code uses markdown fences or headings (e.g. wrapped code), chunkCodeOrText preserves clean code boundaries
    const hasMarkdownHeadings = /^#{1,6}\s+/m.test(markdownContent);
    if (sourceType === 'txt' && hasMarkdownHeadings) {
      return chunkMarkdown(markdownContent, options);
    }
    return chunkCodeOrText(markdownContent, options);
  }

  return chunkMarkdown(markdownContent, options);
}
