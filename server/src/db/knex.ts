import fs from 'node:fs';
import path from 'node:path';
import Knex, { type Knex as KnexInstance } from 'knex';
import * as sqliteVec from 'sqlite-vec';
import { env } from '../config/env.ts';

export type DB = KnexInstance;

export function createKnexInstance(filename: string): DB {
  if (filename !== ':memory:') {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
  }

  return Knex({
    client: 'better-sqlite3',
    connection: { filename },
    useNullAsDefault: true,
    pool: {
      min: 1,
      max: 1,
      afterCreate: (conn: any, done: (err: Error | null, connection: any) => void) => {
        try {
          if (filename !== ':memory:') {
            conn.pragma('journal_mode = WAL');
            conn.pragma('synchronous = NORMAL');
          }
          conn.pragma('foreign_keys = ON');
          sqliteVec.load(conn);
          done(null, conn);
        } catch (err) {
          done(err as Error, conn);
        }
      },
    },
  });
}

let singletonDb: DB | null = null;

export function getDb(): DB {
  if (!singletonDb) {
    singletonDb = createKnexInstance(env.DB_PATH);
  }
  return singletonDb;
}

export async function closeDb(): Promise<void> {
  if (singletonDb) {
    await singletonDb.destroy();
    singletonDb = null;
  }
}
