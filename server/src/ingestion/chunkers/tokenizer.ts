import { getEncoding } from 'js-tiktoken';

const encoder = getEncoding('cl100k_base');

export function countTokens(text: string): number {
  if (!text) return 0;
  return encoder.encode(text).length;
}
