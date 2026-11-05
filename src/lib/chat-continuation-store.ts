import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Viewer } from "./types";
import type { ChatGenerationState } from "./chat-generation";
export type ChatContinuation = {
  conversationId: string;
  requestId: string;
  agentId: string;
  viewer: Viewer;
  state: ChatGenerationState;
  leaseToken?: string;
  exhausted?: boolean;
  finalError?: string;
};
export class ChatContinuationStore {
  constructor(private database: DatabaseSync) {
    database.exec(`CREATE TABLE IF NOT EXISTS chat_continuations (
      conversation_id TEXT NOT NULL, request_id TEXT NOT NULL, org_id TEXT NOT NULL, user_id TEXT NOT NULL,
      status TEXT NOT NULL, payload TEXT NOT NULL, lease_until INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      lease_token TEXT, PRIMARY KEY(conversation_id,request_id));`);
    const columns = database
      .prepare("PRAGMA table_info(chat_continuations)")
      .all();
    if (!columns.some((c) => c.name === "lease_token")) {
      try {
        database.exec(
          "ALTER TABLE chat_continuations ADD COLUMN lease_token TEXT",
        );
      } catch (error) {
        // Another process may have upgraded the shared file after our PRAGMA.
        if (
          !database
            .prepare("PRAGMA table_info(chat_continuations)")
            .all()
            .some((c) => c.name === "lease_token")
        )
          throw error;
      }
    }
    database
      .prepare(
        "DELETE FROM chat_continuations WHERE status IN ('done','cancelled','failed') AND lease_until<?",
      )
      .run(Date.now() - 7 * 86400000);
  }
  save(task: ChatContinuation) {
    const payload = JSON.stringify(task);
    if (payload.length > 400000)
      throw new Error("Chat checkpoint is too large; narrow the request.");
    this.database
      .prepare(
        `INSERT INTO chat_continuations(conversation_id,request_id,org_id,user_id,status,payload,lease_until,attempts) VALUES(?,?,?,?,'active',?,?,0)
      ON CONFLICT(conversation_id,request_id) DO UPDATE SET payload=excluded.payload,lease_until=excluded.lease_until
      WHERE chat_continuations.org_id=excluded.org_id AND chat_continuations.user_id=excluded.user_id
      AND ((chat_continuations.status='active' AND ? IS NULL) OR (chat_continuations.status IN ('processing','finalizing') AND chat_continuations.lease_token=? AND chat_continuations.lease_until>?))`,
      )
      .run(
        task.conversationId,
        task.requestId,
        task.viewer.orgId,
        task.viewer.id,
        payload,
        Date.now() + 90000,
        task.leaseToken || null,
        task.leaseToken || null,
        Date.now(),
      );
  }
  status(viewer: Viewer, conversationId: string) {
    return this.database
      .prepare(
        "SELECT request_id,status FROM chat_continuations WHERE conversation_id=? AND org_id=? AND user_id=? AND status IN ('active','queued','processing','finalizing') ORDER BY lease_until DESC LIMIT 1",
      )
      .get(conversationId, viewer.orgId, viewer.id) as
      { request_id: string; status: string } | undefined;
  }
  transition(
    viewer: Viewer,
    conversationId: string,
    requestId: string,
    status: "queued" | "done" | "cancelled" | "failed" | "finalizing",
    leaseToken?: string,
  ) {
    return this.database
      .prepare(
        "UPDATE chat_continuations SET status=?,lease_until=? WHERE conversation_id=? AND request_id=? AND org_id=? AND user_id=? AND status IN ('active','queued','processing','finalizing') AND (? IS NULL OR (lease_token=? AND lease_until>?))",
      )
      .run(
        status,
        // Failed result persistence must not spin the worker against an outage.
        Date.now() + (status === "finalizing" ? 30000 : 0),
        conversationId,
        requestId,
        viewer.orgId,
        viewer.id,
        leaseToken || null,
        leaseToken || null,
        Date.now(),
      ).changes;
  }
  owns(task: ChatContinuation) {
    return !!this.database
      .prepare(
        `SELECT 1 FROM chat_continuations WHERE conversation_id=? AND request_id=? AND org_id=? AND user_id=?
      AND lease_token=? AND lease_until>? AND status IN ('processing','finalizing')`,
      )
      .get(
        task.conversationId,
        task.requestId,
        task.viewer.orgId,
        task.viewer.id,
        task.leaseToken || "",
        Date.now(),
      );
  }
  claim(): ChatContinuation | undefined {
    const token = randomUUID();
    const now = Date.now();
    const row = this.database
      .prepare(
        `UPDATE chat_continuations
      SET status=CASE WHEN attempts>=6 OR status='finalizing' THEN 'finalizing' ELSE 'processing' END,
          lease_until=?, lease_token=?, attempts=attempts+1
      WHERE (conversation_id,request_id)=(SELECT conversation_id,request_id FROM chat_continuations
        WHERE (status='queued' OR (status IN ('active','processing','finalizing') AND lease_until<?))
        ORDER BY lease_until LIMIT 1)
      RETURNING payload,status`,
      )
      .get(now + 90000, token, now) as
      { payload: string; status: string } | undefined;
    return row
      ? {
          ...JSON.parse(row.payload),
          leaseToken: token,
          exhausted: row.status === "finalizing",
        }
      : undefined;
  }
}
