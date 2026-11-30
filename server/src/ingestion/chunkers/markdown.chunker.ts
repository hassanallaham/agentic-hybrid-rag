import { countTokens } from './tokenizer.ts';

export interface MarkdownChunk {
  index: number;
  headingPath: string;
  content: string;
  contextualContent: string;
  startLine: number;
  endLine: number;
  tokenCount: number;
}

export interface ChunkOptions {
  documentTitle?: string;
  categoryPath?: string;
  maxTokens?: number;
  overlapTokens?: number;
  safetyBuffer?: number;
}

interface ParsedBlock {
  type: 'heading' | 'code' | 'table' | 'paragraph';
  headingPath: string;
  startLine: number;
  endLine: number;
  lines: string[];
  tableHeader?: string[];
}

export function chunkMarkdown(markdown: string, options: ChunkOptions = {}): MarkdownChunk[] {
  const {
    documentTitle = 'Untitled',
    categoryPath = '',
    maxTokens = 512,
    overlapTokens = 64,
    safetyBuffer = 32,
  } = options;

  const normalized = (markdown ?? '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) {
    return [];
  }

  const effectiveMaxTokens = Math.max(64, maxTokens - safetyBuffer);
  const lines = normalized.split('\n');
  const blocks = parseMarkdownBlocks(lines);

  const rawChunks = packBlocksIntoChunks(blocks, {
    documentTitle,
    categoryPath,
    effectiveMaxTokens,
    overlapTokens,
  });

  return rawChunks.map((chunk, idx) => ({
    index: idx,
    headingPath: chunk.headingPath,
    content: chunk.content,
    contextualContent: chunk.contextualContent,
    startLine: chunk.startLine,
    endLine: chunk.endLine,
    tokenCount: chunk.tokenCount,
  }));
}

function parseMarkdownBlocks(lines: string[]): ParsedBlock[] {
  const blocks: ParsedBlock[] = [];
  const headingStack: Array<{ level: number; text: string }> = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const lineNum = i + 1;

    if (line.trim() === '') {
      i++;
      continue;
    }

    // 1. ATX Headings (# through ######)
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2].replace(/#+\s*$/, '').trim();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, text });

      blocks.push({
        type: 'heading',
        headingPath: headingStack.map((h) => h.text).join(' > '),
        startLine: lineNum,
        endLine: lineNum,
        lines: [line],
      });
      i++;
      continue;
    }

    // 2. Fenced Code Blocks (``` or ~~~)
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const fenceChar = fenceMatch[2][0];
      const fenceLen = fenceMatch[2].length;
      const startLine = lineNum;
      const blockLines = [line];
      i++;

      while (i < lines.length) {
        blockLines.push(lines[i]);
        if (lines[i].trim().startsWith(fenceChar.repeat(fenceLen))) {
          i++;
          break;
        }
        i++;
      }

      blocks.push({
        type: 'code',
        headingPath: headingStack.map((h) => h.text).join(' > '),
        startLine,
        endLine: startLine + blockLines.length - 1,
        lines: blockLines,
      });
      continue;
    }

    // 3. Markdown Tables (header + |---| separator)
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const startLine = lineNum;
      const tableHeader = [lines[i], lines[i + 1]];
      const blockLines = [...tableHeader];
      i += 2;

      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        blockLines.push(lines[i]);
        i++;
      }

      blocks.push({
        type: 'table',
        tableHeader,
        headingPath: headingStack.map((h) => h.text).join(' > '),
        startLine,
        endLine: startLine + blockLines.length - 1,
        lines: blockLines,
      });
      continue;
    }

    // 4. Paragraphs / Lists / Blockquotes
    const startLine = lineNum;
    const blockLines: string[] = [];
    while (i < lines.length) {
      const curr = lines[i];
      if (curr.trim() === '') break;
      if (/^#{1,6}\s+/.test(curr)) break;
      if (/^(\s*)(`{3,}|~{3,})/.test(curr)) break;
      if (
        curr.includes('|') &&
        i + 1 < lines.length &&
        /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
      ) {
        break;
      }
      blockLines.push(curr);
      i++;
    }

    blocks.push({
      type: 'paragraph',
      headingPath: headingStack.map((h) => h.text).join(' > '),
      startLine,
      endLine: startLine + blockLines.length - 1,
      lines: blockLines,
    });
  }

  return blocks;
}

function packBlocksIntoChunks(
  blocks: ParsedBlock[],
  opts: {
    documentTitle: string;
    categoryPath: string;
    effectiveMaxTokens: number;
    overlapTokens: number;
  },
) {
  const { documentTitle, categoryPath, effectiveMaxTokens, overlapTokens } = opts;

  const chunks: Array<{
    headingPath: string;
    content: string;
    contextualContent: string;
    startLine: number;
    endLine: number;
    tokenCount: number;
  }> = [];

  let currentLines: string[] = [];
  let currentStartLine: number | null = null;
  let currentEndLine: number | null = null;
  let currentHeadingPath = '';

  const buildHeaderPrefix = (headingPath: string) => {
    const parts = [`Document: ${documentTitle}`];
    if (categoryPath) parts.push(`Category: ${categoryPath}`);
    if (headingPath) parts.push(`Section: ${headingPath}`);
    return `[${parts.join(' | ')}]\n`;
  };

  const flushChunk = () => {
    if (currentLines.length === 0 || currentStartLine === null || currentEndLine === null) return;
    const content = currentLines.join('\n');
    const contextualContent = `${buildHeaderPrefix(currentHeadingPath)}${content}`;
    chunks.push({
      headingPath: currentHeadingPath,
      content,
      contextualContent,
      startLine: currentStartLine,
      endLine: currentEndLine,
      tokenCount: countTokens(contextualContent),
    });
    currentLines = [];
    currentStartLine = null;
    currentEndLine = null;
  };

  for (const block of blocks) {
    if (block.type === 'heading' && currentLines.length > 0) {
      flushChunk();
    }

    const headerTokens = countTokens(buildHeaderPrefix(block.headingPath));
    const availableTokens = Math.max(32, effectiveMaxTokens - headerTokens);

    const blockText = block.lines.join('\n');
    if (countTokens(blockText) > availableTokens) {
      flushChunk();
      const subChunks = splitOversizedBlock(block, availableTokens, overlapTokens);
      for (const sub of subChunks) {
        const content = sub.lines.join('\n');
        const contextualContent = `${buildHeaderPrefix(block.headingPath)}${content}`;
        chunks.push({
          headingPath: block.headingPath,
          content,
          contextualContent,
          startLine: sub.startLine,
          endLine: sub.endLine,
          tokenCount: countTokens(contextualContent),
        });
      }
      continue;
    }

    // Check if adding this block (preserving intermediate blank lines conceptually via direct slice or '\n') fits
    const gapCount =
      currentEndLine !== null && block.startLine > currentEndLine + 1
        ? block.startLine - currentEndLine - 1
        : 0;
    const gapLines = gapCount > 0 ? Array<string>(gapCount).fill('') : [];

    const candidateLines =
      currentLines.length > 0 ? [...currentLines, ...gapLines, ...block.lines] : [...block.lines];
    const candidateTokens = countTokens(candidateLines.join('\n'));

    if (candidateTokens <= availableTokens) {
      if (currentStartLine === null) {
        currentStartLine = block.startLine;
        currentHeadingPath = block.headingPath;
      }
      currentLines = candidateLines;
      currentEndLine = block.endLine;
    } else {
      const prevLines = [...currentLines];
      const prevEndLine = currentEndLine!;
      const prevHeading = currentHeadingPath;
      flushChunk();

      const overlap =
        prevHeading === block.headingPath
          ? extractTrailingOverlap(prevLines, prevEndLine, overlapTokens)
          : null;

      if (overlap) {
        const overlapGap =
          block.startLine > prevEndLine + 1 ? Array<string>(block.startLine - prevEndLine - 1).fill('') : [];
        const merged = [...overlap.lines, ...overlapGap, ...block.lines];
        if (countTokens(merged.join('\n')) <= availableTokens) {
          currentStartLine = overlap.startLine;
          currentLines = merged;
        } else {
          currentStartLine = block.startLine;
          currentLines = [...block.lines];
        }
      } else {
        currentStartLine = block.startLine;
        currentLines = [...block.lines];
      }
      currentEndLine = block.endLine;
      currentHeadingPath = block.headingPath;
    }
  }

  flushChunk();
  return chunks;
}

function splitOversizedBlock(block: ParsedBlock, availableTokens: number, overlapTokens: number) {
  const results: Array<{ startLine: number; endLine: number; lines: string[] }> = [];
  const isTable = block.type === 'table' && Boolean(block.tableHeader);
  const headerLines = isTable ? block.tableHeader! : [];
  const startIdx = isTable ? 2 : 0;

  let accLines = [...headerLines];
  let accStartLine = block.startLine;

  for (let idx = startIdx; idx < block.lines.length; idx++) {
    const line = block.lines[idx];
    const lineNum = block.startLine + idx;

    if (countTokens(line) > availableTokens - countTokens(headerLines.join('\n'))) {
      if (accLines.length > headerLines.length) {
        results.push({
          startLine: accStartLine,
          endLine: lineNum - 1,
          lines: accLines,
        });
        accLines = [...headerLines];
      }

      const pieces = sliceLongSingleLine(line, availableTokens);
      for (const piece of pieces) {
        results.push({
          startLine: lineNum,
          endLine: lineNum,
          lines: isTable ? [...headerLines, piece] : [piece],
        });
      }
      accStartLine = lineNum + 1;
      continue;
    }

    const nextLines = [...accLines, line];
    if (countTokens(nextLines.join('\n')) <= availableTokens) {
      if (accLines.length === headerLines.length) {
        accStartLine = isTable && results.length === 0 ? block.startLine : lineNum;
      }
      accLines = nextLines;
    } else {
      results.push({
        startLine: accStartLine,
        endLine: lineNum - 1,
        lines: accLines,
      });

      if (!isTable && overlapTokens > 0) {
        const overlap = extractTrailingOverlap(accLines, lineNum - 1, overlapTokens);
        accLines = overlap ? [...overlap.lines, line] : [line];
        accStartLine = overlap ? overlap.startLine : lineNum;
      } else {
        accLines = [...headerLines, line];
        accStartLine = lineNum;
      }
    }
  }

  if (accLines.length > headerLines.length) {
    results.push({
      startLine: accStartLine,
      endLine: block.endLine,
      lines: accLines,
    });
  }

  return results;
}

function extractTrailingOverlap(
  lines: string[],
  endLine: number,
  overlapTokens: number,
): { lines: string[]; startLine: number } | null {
  if (!lines || lines.length === 0 || overlapTokens <= 0) return null;
  const kept: string[] = [];
  let tokens = 0;

  for (let i = lines.length - 1; i >= 0; i--) {
    const lineTokens = countTokens(lines[i]);
    if (tokens + lineTokens > overlapTokens) break;
    kept.unshift(lines[i]);
    tokens += lineTokens;
  }

  if (kept.length === 0) return null;
  return {
    lines: kept,
    startLine: endLine - kept.length + 1,
  };
}

function sliceLongSingleLine(line: string, maxTokens: number): string[] {
  const words = line.split(/(\s+)/);
  const slices: string[] = [];
  let current = '';

  for (const word of words) {
    if (countTokens(current + word) <= maxTokens) {
      current += word;
    } else {
      if (current) slices.push(current);
      if (countTokens(word) <= maxTokens) {
        current = word;
      } else {
        // Hard character fallback for unspaced minified tokens
        let sub = '';
        for (const ch of word) {
          if (countTokens(sub + ch) <= maxTokens) {
            sub += ch;
          } else {
            if (sub) slices.push(sub);
            sub = ch;
          }
        }
        current = sub;
      }
    }
  }

  if (current) slices.push(current);
  return slices;
}
