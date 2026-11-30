import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import {
  TaxonomyConflictError,
  TaxonomyNotFoundError,
} from '../../db/repositories/taxonomyRepo.ts';

export function errorMiddleware(
  err: any,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: 'Validation failed',
      details: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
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
