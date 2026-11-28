// Connections to the Rediker DI warehouse. The app reads through `rdi_reader`, which can only SELECT;
// only the loader (`npm run db:load`) uses the root account, to rebuild the schema.
import { createPool as mysqlPool, type Pool, type PoolOptions } from 'mysql2/promise';

export type { Pool } from 'mysql2/promise';

export const WAREHOUSE = process.env.DI_DB_NAME ?? 'rdi_warehouse';
export const READER = 'rdi_reader';
/** Local development default only; deployments set DI_DB_READER_PASSWORD. */
export const readerPassword = () => process.env.DI_DB_READER_PASSWORD ?? 'rdi_reader_local';

const hostOf = () => process.env.DI_DB_HOST_URL ?? 'mysql://127.0.0.1:3309';
export const rootUrl = () => process.env.DI_DB_ROOT_URL ?? 'mysql://root:rdi_local_root@127.0.0.1:3309';
export const readerUrl = () => {
  const u = new URL(hostOf());
  u.username = READER;
  u.password = readerPassword();
  u.pathname = `/${WAREHOUSE}`;
  return u.toString();
};

export function createPool(url: string, opts: PoolOptions = {}): Pool {
  return mysqlPool({ uri: url, connectionLimit: 8, dateStrings: true, decimalNumbers: true, multipleStatements: false, ...(process.env.DI_DB_SSL === '1' ? { ssl: { rejectUnauthorized: true } } : {}), ...opts });
}

/** The read-only pool every agent and page uses. */
export const readerPool = () => createPool(readerUrl());

/** Whether the warehouse has a completed build. */
export async function warehouseAvailable(pool: Pool): Promise<boolean> {
  try {
    const [rows] = (await pool.query("SELECT 1 FROM meta_build WHERE state = 'completed' LIMIT 1")) as unknown as [unknown[]];
    return rows.length > 0;
  } catch {
    return false;
  }
}
