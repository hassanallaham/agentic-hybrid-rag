import path from 'node:path';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DB_PATH: z.string().default('./data/app.sqlite'),
  UPLOADS_DIR: z.string().default('./data/uploads'),
  APP_SECRET: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  COHERE_API_KEY: z.string().optional(),
  JINA_API_KEY: z.string().optional(),
});

export type EnvConfig = z.infer<typeof envSchema>;

export function loadEnv(): EnvConfig {
  const parsed = envSchema.parse(process.env);
  return {
    ...parsed,
    DB_PATH: parsed.DB_PATH === ':memory:' ? ':memory:' : path.resolve(parsed.DB_PATH),
    UPLOADS_DIR: path.resolve(parsed.UPLOADS_DIR),
  };
}

export const env = loadEnv();
