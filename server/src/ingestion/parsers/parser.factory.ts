import path from 'node:path';
import type { AppSettings } from '../../db/repositories/settingsRepo.ts';
import { parseImageFile } from './image.parser.ts';
import { parseMarkdownFile, type ParsedDocument } from './markdown.parser.ts';
import { parsePdfFile } from './pdf.parser.ts';
import { parseTextFile } from './text.parser.ts';
import { parseHtmlFile } from './web.parser.ts';

export async function parseUploadedFile(
  filePath: string,
  mimeType: string,
  originalName: string,
  settings: AppSettings,
  pdfTierOverride?: 'auto' | 'text' | 'vision' | 'ocr',
): Promise<ParsedDocument> {
  const ext = path.extname(originalName).toLowerCase();

  if (ext === '.pdf' || mimeType === 'application/pdf') {
    return parsePdfFile(filePath, settings, {
      originalName,
      tierOverride: pdfTierOverride,
    });
  }

  if (ext === '.md' || ext === '.markdown' || mimeType === 'text/markdown') {
    return parseMarkdownFile(filePath, originalName);
  }

  if (ext === '.html' || ext === '.htm' || mimeType === 'text/html') {
    return parseHtmlFile(filePath, originalName);
  }

  if (
    ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext) ||
    mimeType.startsWith('image/')
  ) {
    return parseImageFile(filePath, mimeType, settings, originalName);
  }

  return parseTextFile(filePath, originalName);
}
