import { DurableObject } from "cloudflare:workers";
import type { InboxServerEvent } from "../lib/chats.ts";
import { generateSessionToken, sha256Hex } from "../lib/crypto.ts";
import type { AppBindings } from "../types.ts";

const WS_TICKET_TTL_MS = 30_000;

type InboxSocketAttachment = {
  userId: string;
};

type TicketRow = {
  scope: string;
  expires_at_ms: number;
};

/**
 * Per-user Durable Object (one instance per user, addressed by `userId`).
 *
 * Responsibilities:
 * 1. Maintains hibernatable WebSockets for live inbox updates (new conversations, last-message
 *    previews, unread badges, read receipts, and conversation deletions across all devices).
 * 2. Issues and atomically consumes short-lived (30s) single-use WebSocket authentication tickets
 *    in local SQLite so WebSocket handshakes never leak long-lived session tokens and incur zero
 *    D1 writes.
 */
export class UserInbox extends DurableObject<AppBindings> {
  constructor(ctx: DurableObjectState, env: AppBindings) {
    super(ctx, env);

    // Reply to keepalive pings at the edge without waking the Durable Object.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));

    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS ws_tickets (
          token_hash TEXT PRIMARY KEY,
          scope TEXT NOT NULL,
          expires_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ws_tickets_expires ON ws_tickets(expires_at_ms);
      `);
    });
  }

  async issueTicket(
    userId: string,
    scope: string
  ): Promise<{ ticket: string; expiresAt: string }> {
    const secret = generateSessionToken();
    const tokenHash = await sha256Hex(secret);
    const now = Date.now();
    const expiresAtMs = now + WS_TICKET_TTL_MS;

    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM ws_tickets WHERE expires_at_ms <= ?", now);
      this.ctx.storage.sql.exec(
        "INSERT INTO ws_tickets (token_hash, scope, expires_at_ms) VALUES (?, ?, ?)",
        tokenHash,
        scope,
        expiresAtMs
      );
    });

    return {
      ticket: `${userId}.${secret}`,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  async consumeTicket(secret: string, expectedScope: string): Promise<boolean> {
    if (!secret) {
      return false;
    }

    const tokenHash = await sha256Hex(secret);
    const now = Date.now();

    return this.ctx.storage.transactionSync(() => {
      const rows = this.ctx.storage.sql
        .exec<TicketRow>(
          "SELECT scope, expires_at_ms FROM ws_tickets WHERE token_hash = ?",
          tokenHash
        )
        .toArray();
      const row = rows[0];

      // Always prune expired entries and consume matched ticket atomically (single-use).
      this.ctx.storage.sql.exec(
        "DELETE FROM ws_tickets WHERE token_hash = ? OR expires_at_ms <= ?",
        tokenHash,
        now
      );

      if (!row) {
        return false;
      }
      return row.scope === expectedScope && row.expires_at_ms > now;
    });
  }

  async notify(event: InboxServerEvent): Promise<void> {
    const payload = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(payload);
      } catch {
        try {
          ws.close(1011, "Delivery failed");
        } catch {
          // Ignore already-closed sockets
        }
      }
    }
  }

  async purgeInbox(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(1000, "Account deleted");
      } catch {
        // Ignore already-closed sockets
      }
    }
    await this.ctx.storage.deleteAll();
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const userId = request.headers.get("X-Chat-User-Id");
    if (!userId) {
      return new Response("Missing authenticated user", { status: 401 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server, [`user:${userId}`]);
    const attachment: InboxSocketAttachment = { userId };
    server.serializeAttachment(attachment);

    const ready: InboxServerEvent = { type: "inbox.ready" };
    server.send(JSON.stringify(ready));

    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer): Promise<void> {
    // Inbox sockets are server-push only ("ping"/"pong" is handled via edge auto-response).
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Ignore already-closed sockets
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "Socket error");
    } catch {
      // Ignore already-closed sockets
    }
  }
}
