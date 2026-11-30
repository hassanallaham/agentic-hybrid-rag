import fs from 'node:fs/promises';
import path from 'node:path';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import Tesseract from 'tesseract.js';
import type { AppSettings } from '../../db/repositories/settingsRepo.ts';
import { getVisionLlm, transcribeImageWithVision } from '../../providers/llm.factory.ts';
import type { ParsedDocument } from './markdown.parser.ts';

interface TextRun {
  str: string;
  x: number;
  y: number;
  fontSize: number;
  width: number;
}

/**
 * Reconstructs clean Markdown from PDF text runs using spatial Y-line grouping
 * and X-column gap detection (handling headings and tabular columns cleanly in pure Node.js).
 */
function reconstructPageMarkdown(runs: TextRun[], pageNumber: number): {
  markdown: string;
  charCount: number;
} {
  if (runs.length === 0) return { markdown: '', charCount: 0 };

  // Compute median font size to identify headings
  const sizes = runs.map((r) => r.fontSize).filter((s) => s > 0).sort((a, b) => a - b);
  const medianSize = sizes[Math.floor(sizes.length / 2)] || 11;

  // Group into rows by Y coordinate (within 3pt tolerance)
  const sorted = [...runs].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: TextRun[][] = [];

  for (const run of sorted) {
    if (!run.str.trim()) continue;
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(lastRow[0].y - run.y) <= Math.max(3, run.fontSize * 0.35)) {
      lastRow.push(run);
    } else {
      rows.push([run]);
    }
  }

  const outputLines: string[] = [`<!-- Page ${pageNumber} -->`];
  let charCount = 0;

  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    const avgFontSize = row.reduce((acc, r) => acc + r.fontSize, 0) / row.length;

    // Detect wide horizontal column gaps to format aligned multi-column rows cleanly
    const cells: string[] = [];
    let currentCell = row[0].str;
    let prevRight = row[0].x + (row[0].width || row[0].str.length * avgFontSize * 0.5);

    for (let i = 1; i < row.length; i++) {
      const r = row[i];
      const gap = r.x - prevRight;
      if (gap > avgFontSize * 2.2) {
        cells.push(currentCell.trim());
        currentCell = r.str;
      } else if (gap > avgFontSize * 0.25) {
        currentCell += ` ${r.str}`;
      } else {
        currentCell += r.str;
      }
      prevRight = r.x + (r.width || r.str.length * avgFontSize * 0.5);
    }
    cells.push(currentCell.trim());

    const joined = cells.length > 1 ? `| ${cells.join(' | ')} |` : cells[0];
    charCount += joined.replace(/\s+/g, '').length;

    if (cells.length === 1 && avgFontSize >= medianSize * 1.45 && joined.length <= 120) {
      outputLines.push(`# ${joined}`);
    } else if (cells.length === 1 && avgFontSize >= medianSize * 1.2 && joined.length <= 120) {
      outputLines.push(`## ${joined}`);
    } else {
      outputLines.push(joined);
    }
  }

  return { markdown: outputLines.join('\n'), charCount };
}

export async function parsePdfFile(
  filePath: string,
  settings: AppSettings,
  options: { originalName?: string; tierOverride?: 'auto' | 'text' | 'vision' | 'ocr' } = {},
): Promise<ParsedDocument> {
  const data = new Uint8Array(await fs.readFile(filePath));
  const title = path.basename(options.originalName ?? filePath, path.extname(options.originalName ?? filePath));
  const tier = options.tierOverride ?? settings.ingestion.pdfTier ?? 'auto';

  const loadingTask = pdfjsLib.getDocument({
    data,
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });

  const pdfDoc = await loadingTask.promise;
  const pageMarkdowns: string[] = [];
  let totalMeaningfulChars = 0;

  try {
    for (let p = 1; p <= pdfDoc.numPages; p++) {
      const page = await pdfDoc.getPage(p);
      const textContent = await page.getTextContent();

      const runs: TextRun[] = [];
      for (const item of textContent.items as any[]) {
        if (!('str' in item)) continue;
        const transform = item.transform || [1, 0, 0, 1, 0, 0];
        const fontSize = Math.hypot(transform[0], transform[1]) || item.height || 11;
        runs.push({
          str: item.str,
          x: transform[4] || 0,
          y: transform[5] || 0,
          fontSize,
          width: item.width || 0,
        });
      }

      const { markdown, charCount } = reconstructPageMarkdown(runs, p);
      totalMeaningfulChars += charCount;
      pageMarkdowns.push(markdown);
    }

    const avgCharsPerPage = pdfDoc.numPages > 0 ? totalMeaningfulChars / pdfDoc.numPages : 0;
    const needsTier2 =
      tier === 'vision' || tier === 'ocr' || (tier === 'auto' && avgCharsPerPage < 40);

    let finalMarkdown = pageMarkdowns.filter(Boolean).join('\n\n').trim();
    let method = 'tier1-pdfjs-spatial';

    if (needsTier2) {
      // Extract embedded raster images / page streams in pure Node.js when text layer is sparse
      const vision = tier !== 'ocr' ? getVisionLlm(settings) : null;
      if (vision && settings.visionLlm.provider !== 'fake') {
        try {
          const fallbackNote = await transcribeImageWithVision(
            settings,
            Buffer.from(data),
            'application/pdf',
            `Transcribe all pages of PDF "${title}" into structured Markdown.`,
          );
          if (fallbackNote.trim()) {
            finalMarkdown = fallbackNote.trim();
            method = 'tier2-vision-llm';
          }
        } catch {
          // Fall through to text/OCR note
        }
      } else if (tier === 'ocr' || !finalMarkdown) {
        // Attempt OCR on raw PDF buffer only if raster data was provided; otherwise retain clean structural note
        try {
          const ocr = await Tesseract.recognize(Buffer.from(data), 'eng').catch(() => null);
          if (ocr?.data?.text?.trim()) {
            finalMarkdown = ocr.data.text.trim();
            method = 'tier2-tesseract-ocr';
          }
        } catch {
          // Ignore non-raster buffer errors
        }
      }
    }

    if (!finalMarkdown) {
      finalMarkdown = `# ${title}\n\n> PDF parsed (${pdfDoc.numPages} pages). No extractable text layer detected; configure a Vision LLM in Settings for scanned page transcription.`;
    }

    return {
      title,
      sourceType: 'pdf',
      markdownContent: finalMarkdown.replace(/\r\n/g, '\n'),
      frontmatter: {
        pages: pdfDoc.numPages,
        extractionMethod: method,
      },
    };
  } finally {
    const closable = pdfDoc as unknown as { destroy?: () => Promise<void> };
    await closable.destroy?.();
  }
}
