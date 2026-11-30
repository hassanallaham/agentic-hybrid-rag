import fs from 'node:fs/promises';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import { assertSafeExternalUrl } from '../../utils/ssrfGuard.ts';
import type { ParsedDocument } from './markdown.parser.ts';

function createTurndown(): TurndownService {
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  });
  td.use(gfm);
  return td;
}

export function parseHtmlString(
  html: string,
  options: { url?: string; fallbackTitle?: string } = {},
): ParsedDocument {
  const dom = new JSDOM(html, {
    url: options.url || 'https://example.local/',
  });

  const reader = new Readability(dom.window.document);
  const article = reader.parse();

  const turndown = createTurndown();
  const rawTitle =
    article?.title?.trim() ||
    dom.window.document.title?.trim() ||
    options.fallbackTitle ||
    'Web Document';

  const htmlBody = article?.content || dom.window.document.body?.innerHTML || html;
  const markdownBody = turndown.turndown(htmlBody).replace(/\r\n/g, '\n').trim();

  const headerParts: string[] = [`# ${rawTitle}`];
  if (options.url) {
    headerParts.push(`> Source URL: ${options.url}`);
  }
  if (article?.byline) {
    headerParts.push(`> Author: ${article.byline}`);
  }

  const fullMarkdown = `${headerParts.join('\n')}\n\n${markdownBody}`.trim();

  return {
    title: rawTitle,
    sourceType: 'html',
    markdownContent: fullMarkdown,
    frontmatter: {
      sourceUrl: options.url ?? null,
      byline: article?.byline ?? null,
      excerpt: article?.excerpt ?? null,
    },
  };
}

export async function fetchAndParseWebUrl(
  rawUrl: string,
  customTitle?: string,
): Promise<ParsedDocument> {
  const safeUrl = await assertSafeExternalUrl(rawUrl);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(safeUrl.toString(), {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'AgenticHybridRAG/2.0 (+local-knowledge-fetcher)',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} while fetching ${safeUrl.toString()}`);
    }

    // Re-validate final redirected URL against SSRF
    if (response.url) {
      await assertSafeExternalUrl(response.url);
    }

    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > 10 * 1024 * 1024) {
      throw new Error('Remote HTML document exceeds 10 MB limit.');
    }

    const html = await response.text();
    if (Buffer.byteLength(html, 'utf8') > 10 * 1024 * 1024) {
      throw new Error('Remote HTML document exceeds 10 MB limit.');
    }

    const parsed = parseHtmlString(html, {
      url: response.url || safeUrl.toString(),
      fallbackTitle: customTitle || safeUrl.hostname,
    });

    if (customTitle && customTitle.trim()) {
      parsed.title = customTitle.trim();
    }
    return parsed;
  } finally {
    clearTimeout(timeout);
  }
}

export async function parseHtmlFile(filePath: string, originalName?: string): Promise<ParsedDocument> {
  const html = await fs.readFile(filePath, 'utf8');
  return parseHtmlString(html, {
    fallbackTitle: path.basename(originalName ?? filePath, path.extname(originalName ?? filePath)),
  });
}
