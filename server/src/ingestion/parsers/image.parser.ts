import fs from 'node:fs/promises';
import path from 'node:path';
import Tesseract from 'tesseract.js';
import type { AppSettings } from '../../db/repositories/settingsRepo.ts';
import { getVisionLlm, transcribeImageWithVision } from '../../providers/llm.factory.ts';
import type { ParsedDocument } from './markdown.parser.ts';

async function runTesseractOcr(imageBuffer: Buffer): Promise<string> {
  const result = await Tesseract.recognize(imageBuffer, 'eng');
  return (result.data?.text ?? '').replace(/\r\n/g, '\n').trim();
}

export async function parseImageFile(
  filePath: string,
  mimeType: string,
  settings: AppSettings,
  originalName?: string,
): Promise<ParsedDocument> {
  const buffer = await fs.readFile(filePath);
  const title = path.basename(originalName ?? filePath);
  const visionModel = getVisionLlm(settings);

  let extractedMarkdown = '';
  let extractionMethod = 'tesseract-ocr';

  if (visionModel) {
    try {
      extractedMarkdown = await transcribeImageWithVision(
        settings,
        buffer,
        mimeType || 'image/png',
        `Transcribe any text, tables, or UI/code shown in "${title}", and describe diagrams or photos clearly in Markdown.`,
      );
      extractionMethod = `vision:${settings.visionLlm.enabled ? settings.visionLlm.provider : settings.llm.provider}`;
    } catch {
      extractedMarkdown = '';
    }
  }

  if (!extractedMarkdown.trim()) {
    const ocrText = await runTesseractOcr(buffer).catch(() => '');
    extractedMarkdown = ocrText
      ? `# Image OCR: ${title}\n\n${ocrText}`
      : `# Image Asset: ${title}\n\n> Binary image (${mimeType}) stored locally. Enable a Vision LLM in Settings for rich diagram description.`;
  }

  return {
    title,
    sourceType: 'image',
    markdownContent: extractedMarkdown.replace(/\r\n/g, '\n').trim(),
    frontmatter: { mimeType, extractionMethod },
  };
}
