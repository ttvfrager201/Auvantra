function sqlOperation(sql: string) {
  const word = sql.trim().split(" ")[0].toUpperCase();
  return ["SELECT", "INSERT", "UPDATE", "DELETE", "WITH"].includes(word)
    ? word
    : "OTHER";
}
import { runtimeLog, errorCode } from "./telemetry";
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

function pgQueries(client: Pool | PoolClient, channel = "work"): Queries {
  return {
    async query<Row extends object>(sql: string, values: unknown[] = []) {
      const start = performance.now();
      let ok = false;
      try {
        const rows = (await client.query<Row>(sql, values)).rows;
        ok = true;
        return rows;
      } catch (error) {
        runtimeLog({
          event: "database_failed",
          channel,
          operation: sqlOperation(sql),
          code: errorCode(error),
          ok: false,
          ms: performance.now() - start,
        });
        throw error;
      } finally {
        if (ok && performance.now() - start > 50)
          runtimeLog({
            event: "database_slow",
            channel,
            operation: sqlOperation(sql),
            ok: true,
            ms: performance.now() - start,
          });
      }
    },
  };
}

export function pgDb(pool: Pool, memberId?: string, channel = "work"): Db {
  if (
    memberId !== undefined &&
    !(
      memberId.length === 36 &&
      [...memberId].every((c, i) =>
        [8, 13, 18, 23].includes(i)
          ? c === "-"
          : "0123456789abcdefABCDEF".includes(c),
      )
    )
  )
    throw new Error("Invalid runtime subject");
  async function transaction<T>(work: (tx: Queries) => Promise<T>): Promise<T> {
    const checkout = performance.now();
    let client: PoolClient;
    try {
      client = await pool.connect();
    } catch (error) {
      runtimeLog({
        event: "database_checkout_failed",
        channel,
        code: errorCode(error),
        ok: false,
        ms: performance.now() - checkout,
        waiting: pool.waitingCount,
        idle: pool.idleCount,
        total: pool.totalCount,
      });
      throw error;
    }
    if (performance.now() - checkout > 20)
      runtimeLog({
        event: "database_checkout",
        channel,
        ok: true,
        ms: performance.now() - checkout,
        waiting: pool.waitingCount,
        idle: pool.idleCount,
        total: pool.totalCount,
      });
    let discard = false;
    try {
      // UUID validation above makes these literals non-interpretable. One setup
      // round trip replaces BEGIN + SET ROLE + claims, still transaction-local.
      await client.query(
        memberId === undefined
          ? "begin"
          : `begin; set local role rt_worker; select set_config('request.jwt.claim.sub','${memberId}',true),set_config('request.jwt.claims','{"sub":"${memberId}"}',true)`,
      );
      const result = await work(pgQueries(client, channel));
      await client.query("commit");
      return result;
    } catch (error) {
      try {
        await client.query("rollback");
      } catch {
        discard = true;
      }
      runtimeLog({
        event: "database_transaction_failed",
        channel,
        code: errorCode(error),
        ok: false,
        ms: performance.now() - checkout,
      });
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
