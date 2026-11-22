import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';

import * as schema from './schema.js';

const connectionString = process.env.DATABASE_URL ?? 'postgres://auction:auction@localhost:55436/auction_part_6';

export function createDatabase() {
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 1000 });
  const db = drizzle(pool, { schema });
  return { db, pool };
}

export type Database = ReturnType<typeof createDatabase>['db'];
export type DatabaseTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type DatabaseSession = Database | DatabaseTransaction;
