import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import {
  TaxonomyConflictError,
  TaxonomyNotFoundError,
} from '../../db/repositories/taxonomyRepo.ts';

export function errorMiddleware(
  err: any,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  console.error(`[API Error] ${req.method} ${req.originalUrl}:`, err);

  if (err instanceof ZodError) {
    const details = err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`);
    res.status(400).json({
      error: `Validation failed: ${details.join('; ')}`,
      details,
    });
    return;
  }

  if (err instanceof TaxonomyConflictError) {
    res.status(409).json({ error: err.message });
    return;
  }

  if (err instanceof TaxonomyNotFoundError) {
    res.status(404).json({ error: err.message });
    return;
  }

  if (err?.name === 'MulterError' || err?.message?.startsWith('Unsupported file extension')) {
    res.status(400).json({ error: err.message });
    return;
  }

  const status = typeof err?.statusCode === 'number' ? err.statusCode : 500;
  res.status(status).json({
    error: err?.message || 'Internal server error',
  });
}
