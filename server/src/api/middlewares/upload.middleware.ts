import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';

export const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.md',
  '.markdown',
  '.txt',
  '.log',
  '.csv',
  '.json',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.sql',
  '.yaml',
  '.yml',
  '.css',
  '.sh',
  '.html',
  '.htm',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
]);

export function sanitizeFilename(raw: string): string {
  const base = path.basename(raw || 'upload.txt');
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_{2,}/g, '_');
  return cleaned.slice(0, 120) || 'upload.txt';
}

export function createUploadMiddleware(uploadsDir: string) {
  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      const now = new Date();
      const yyyy = String(now.getUTCFullYear());
      const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
      const targetDir = path.join(uploadsDir, yyyy, mm);
      fs.mkdirSync(targetDir, { recursive: true });
      cb(null, targetDir);
    },
    filename: (_req, file, cb) => {
      const unique = crypto.randomUUID().slice(0, 12);
      const safe = sanitizeFilename(file.originalname);
      cb(null, `${unique}-${safe}`);
    },
  });

  return multer({
    storage,
    limits: {
      fileSize: 50 * 1024 * 1024, // 50 MB per file
      files: 10,
    },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        cb(new Error(`Unsupported file extension: "${ext || 'none'}"`));
        return;
      }
      cb(null, true);
    },
  });
}
