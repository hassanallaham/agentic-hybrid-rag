import { countTokens } from './tokenizer.ts';
import type { ChunkOptions, MarkdownChunk } from './markdown.chunker.ts';

const BOUNDARY_PATTERNS = [
  /^\s*(export\s+)?(async\s+)?function\s+\w+/,
  /^\s*(export\s+)?(default\s+)?(abstract\s+)?class\s+\w+/,
  /^\s*(export\s+)?(interface|type|const|let)\s+\w+\s*[=:{]/,
  /^\s*(def|class|async\s+def)\s+\w+/,
  /^\s*(func|type|struct)\s+\w+/,
  /^\s*$/,
];

function isLogicalBoundary(line: string): boolean {
  return BOUNDARY_PATTERNS.some((re) => re.test(line));
}

export function chunkCodeOrText(rawContent: string, options: ChunkOptions = {}): MarkdownChunk[] {
  const {
    documentTitle = 'Untitled',
    categoryPath = '',
    maxTokens = 512,
    overlapTokens = 48,
    safetyBuffer = 32,
  } = options;

  const normalized = (rawContent ?? '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) return [];

  const lines = normalized.split('\n');
  const buildHeader = () => {
    const parts = [`Document: ${documentTitle}`];
    if (categoryPath) parts.push(`Category: ${categoryPath}`);
    return `[${parts.join(' | ')}]\n`;
  };

  const header = buildHeader();
  const availableTokens = Math.max(48, maxTokens - safetyBuffer - countTokens(header));

  const chunks: MarkdownChunk[] = [];
  let currentLines: string[] = [];
  let startLine = 1;

  const flush = (endLine: number) => {
    if (currentLines.length === 0) return;
    const content = currentLines.join('\n');
    const contextualContent = `${header}${content}`;
    chunks.push({
      index: chunks.length,
      headingPath: '',
      content,
      contextualContent,
      startLine,
      endLine,
      tokenCount: countTokens(contextualContent),
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;

    // Handle single giant line
    if (countTokens(line) > availableTokens) {
      if (currentLines.length > 0) {
        flush(lineNum - 1);
        currentLines = [];
      }
      const words = line.split(/(\s+)/);
      let piece = '';
      for (const w of words) {
        if (countTokens(piece + w) <= availableTokens) {
          piece += w;
        } else {
          if (piece) {
            const contextualContent = `${header}${piece}`;
            chunks.push({
              index: chunks.length,
              headingPath: '',
              content: piece,
              contextualContent,
              startLine: lineNum,
              endLine: lineNum,
              tokenCount: countTokens(contextualContent),
            });
          }
          piece = w;
        }
      }
      if (piece) {
        const contextualContent = `${header}${piece}`;
        chunks.push({
          index: chunks.length,
          headingPath: '',
          content: piece,
          contextualContent,
          startLine: lineNum,
          endLine: lineNum,
          tokenCount: countTokens(contextualContent),
        });
      }
      startLine = lineNum + 1;
      continue;
    }

    const candidate = [...currentLines, line];
    const candidateTokens = countTokens(candidate.join('\n'));

    if (candidateTokens <= availableTokens) {
      if (currentLines.length === 0) startLine = lineNum;
      currentLines = candidate;
    } else {
      // Backtrack slightly if a recent logical boundary exists within last 30% of chunk
      let splitAt = currentLines.length;
      const minKeep = Math.floor(currentLines.length * 0.65);
      for (let k = currentLines.length - 1; k >= minKeep; k--) {
        if (isLogicalBoundary(currentLines[k])) {
          splitAt = k;
          break;
        }
      }

      const emitLines = currentLines.slice(0, splitAt);
      const carriedLines = currentLines.slice(splitAt);
      const emitEndLine = startLine + emitLines.length - 1;

      if (emitLines.length > 0) {
        const content = emitLines.join('\n');
        const contextualContent = `${header}${content}`;
        chunks.push({
          index: chunks.length,
          headingPath: '',
          content,
          contextualContent,
          startLine,
          endLine: emitEndLine,
          tokenCount: countTokens(contextualContent),
        });
      }

      // Apply trailing overlap from emitted lines if carriedLines is empty
      const overlap: string[] = [];
      if (carriedLines.length === 0 && overlapTokens > 0) {
        let tok = 0;
        for (let k = emitLines.length - 1; k >= 0; k--) {
          const lt = countTokens(emitLines[k]);
          if (tok + lt > overlapTokens) break;
          overlap.unshift(emitLines[k]);
          tok += lt;
        }
      }

      currentLines = [...overlap, ...carriedLines, line];
      startLine = emitEndLine + 1 - overlap.length;
    }
  }

  flush(lines.length);
  return chunks;
}
