import type { PGlite } from "@electric-sql/pglite";
import type { Pool, PoolClient } from "pg";

export interface Queries {
  query<Row extends object = Record<string, unknown>>(
    sql: string,
    values?: unknown[],
  ): Promise<Row[]>;
}

export interface Db extends Queries {
  transaction<T>(work: (tx: Queries) => Promise<T>): Promise<T>;
}

function pgQueries(client: Pool | PoolClient): Queries {
  return {
    async query<Row extends object>(sql: string, values: unknown[] = []) {
      return (await client.query<Row>(sql, values)).rows;
    },
  };
}

export function pgDb(pool: Pool, memberId?: string): Db {
  async function transaction<T>(work: (tx: Queries) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    let discard = false;
    try {
      await client.query("begin");
      if (memberId !== undefined) {
        await client.query("set local role rt_worker");
        await client.query(
          "select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",
          [memberId, JSON.stringify({ sub: memberId })],
        );
      }
      const result = await work(pgQueries(client));
      await client.query("commit");
      return result;
    } catch (error) {
      try {
        await client.query("rollback");
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }
  return {
    query:
      memberId === undefined
        ? pgQueries(pool).query
        : <Row extends object>(sql: string, values?: unknown[]) =>
            transaction((tx) => tx.query<Row>(sql, values)),
    transaction,
  };
}

function liteQueries(client: Pick<PGlite, "query">): Queries {
  return {
    async query<Row extends object>(sql: string, values: unknown[] = []) {
      return (await client.query<Row>(sql, values)).rows;
    },
  };
}

export function pgliteDb(client: PGlite): Db {
  return {
    ...liteQueries(client),
    transaction: (work) => client.transaction((tx) => work(liteQueries(tx))),
  };
}
