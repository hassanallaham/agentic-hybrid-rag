import type { AppSettings } from '../db/repositories/settingsRepo.ts';

export interface RerankCandidate {
  chunkId: number;
  content: string;
  rrfScore: number;
}

export interface RerankResult {
  chunkId: number;
  rerankScore: number;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

/**
 * Pure TypeScript lexical + exact-phrase + proximity cross-scorer.
 * Zero Python/native dependency; improves precision over raw RRF by rewarding
 * multi-term coverage and adjacent query phrases within the chunk.
 */
function localCrossScore(query: string, candidates: RerankCandidate[]): RerankResult[] {
  const qTokens = Array.from(new Set(tokenize(query)));
  const qLower = query.toLowerCase().trim();

  return candidates
    .map((c) => {
      const cLower = c.content.toLowerCase();
      const cTokens = tokenize(c.content);
      const cSet = new Set(cTokens);

      const matchedTerms = qTokens.filter((t) => cSet.has(t)).length;
      const coverage = qTokens.length > 0 ? matchedTerms / qTokens.length : 0;

      // Bigram overlap bonus
      let bigramBonus = 0;
      for (let i = 0; i < qTokens.length - 1; i++) {
        const pair = `${qTokens[i]} ${qTokens[i + 1]}`;
        if (cLower.includes(pair)) bigramBonus += 0.25;
      }

      const exactPhraseBonus = qLower.length >= 6 && cLower.includes(qLower) ? 0.5 : 0;
      const score = coverage * 0.6 + Math.min(0.5, bigramBonus) + exactPhraseBonus + c.rrfScore * 5;

      return { chunkId: c.chunkId, rerankScore: score };
    })
    .sort((a, b) => b.rerankScore - a.rerankScore);
}

export async function rerankCandidates(
  settings: AppSettings,
  query: string,
  candidates: RerankCandidate[],
): Promise<RerankResult[]> {
  if (!settings.reranker.enabled || settings.reranker.provider === 'none' || candidates.length === 0) {
    return candidates.map((c) => ({ chunkId: c.chunkId, rerankScore: c.rrfScore }));
  }

  const provider = settings.reranker.provider;

  if (provider === 'local-bm25' || provider === 'fake') {
    return localCrossScore(query, candidates);
  }

  if (provider === 'cohere') {
    const apiKey = settings.reranker.apiKey?.trim() || process.env.COHERE_API_KEY;
    if (!apiKey) return localCrossScore(query, candidates);

    const resp = await fetch('https://api.cohere.com/v2/rerank', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: settings.reranker.model || 'rerank-v3.5',
        query,
        documents: candidates.map((c) => c.content),
        top_n: candidates.length,
      }),
    });

    if (!resp.ok) {
      return localCrossScore(query, candidates);
    }

    const data = (await resp.json()) as {
      results: Array<{ index: number; relevance_score: number }>;
    };
    return data.results.map((r) => ({
      chunkId: candidates[r.index].chunkId,
      rerankScore: r.relevance_score,
    }));
  }

  if (provider === 'jina') {
    const apiKey = settings.reranker.apiKey?.trim() || process.env.JINA_API_KEY;
    if (!apiKey) return localCrossScore(query, candidates);

    const resp = await fetch('https://api.jina.ai/v1/rerank', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: settings.reranker.model || 'jina-reranker-v2-base-multilingual',
        query,
        documents: candidates.map((c) => c.content),
        top_n: candidates.length,
      }),
    });

    if (!resp.ok) {
      return localCrossScore(query, candidates);
    }

    const data = (await resp.json()) as {
      results: Array<{ index: number; relevance_score: number }>;
    };
    return data.results.map((r) => ({
      chunkId: candidates[r.index].chunkId,
      rerankScore: r.relevance_score,
    }));
  }

  return localCrossScore(query, candidates);
}
