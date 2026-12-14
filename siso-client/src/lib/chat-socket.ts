import { AppState, type AppStateStatus, Platform } from 'react-native';

import { AuthApiError } from '@/lib/auth-api';

export type SocketConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'closed';

const PING_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;
// After the app returns to the foreground the socket may look OPEN but be dead: probe it quickly.
const FOREGROUND_PROBE_TIMEOUT_MS = 4_000;
// A handshake that neither opens nor fails must not leave the UI on "Connecting…" forever.
const CONNECT_TIMEOUT_MS = 12_000;
const BASE_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 15_000;

type ReconnectingChatSocketOptions<TEvent> = {
  getUrl: () => Promise<string>;
  onEvent: (event: TEvent) => void;
  onStateChange?: (state: SocketConnectionState) => void;
  onOpen?: (isReconnect: boolean) => void;
};

/**
 * Resilient cross-platform WebSocket client for Cloudflare Durable Object Hibernation sockets.
 *
 * - Mints a fresh single-use ticket (`getUrl`) before every connect/reconnect.
 * - Sends plain `"ping"` frames every 25s (handled by the edge auto-response without waking DOs).
 * - Uses exponential backoff with jitter and wakes immediately on foreground/online transitions.
 */
export class ReconnectingChatSocket<TEvent> {
  private ws: WebSocket | null = null;
  private state: SocketConnectionState = 'connecting';
  private closed = false;
  private hasConnectedOnce = false;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private connectInFlight = false;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanupListeners: (() => void)[] = [];

  constructor(private readonly options: ReconnectingChatSocketOptions<TEvent>) {
    this.attachLifecycleListeners();
    void this.connect();
  }

  get connectionState(): SocketConnectionState {
    return this.state;
  }

  sendJson(payload: unknown): boolean {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.clearTimers();
    for (const cleanup of this.cleanupListeners) {
      cleanup();
    }
    this.cleanupListeners = [];

    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close(1000, 'Client closed');
      } catch {
        // Ignore close errors
      }
    }
    this.setState('closed');
  }

  private setState(next: SocketConnectionState): void {
    if (this.state === next) {
      return;
    }
    this.state = next;
    this.options.onStateChange?.(next);
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearConnectTimer();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.pongTimer !== null) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private clearHeartbeat(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.pongTimer !== null) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private startHeartbeat(socket: WebSocket): void {
    this.clearHeartbeat();
    this.pingTimer = setInterval(() => {
      this.probe(socket, PONG_TIMEOUT_MS);
    }, PING_INTERVAL_MS);
  }

  /** Sends a ping and drops the socket if nothing (pong or traffic) arrives in time. */
  private probe(socket: WebSocket, timeoutMs: number): void {
    if (this.closed || this.ws !== socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      socket.send('ping');
    } catch {
      this.dropSocket(socket);
      return;
    }
    if (this.pongTimer !== null) {
      clearTimeout(this.pongTimer);
    }
    this.pongTimer = setTimeout(() => {
      this.pongTimer = null;
      this.dropSocket(socket);
    }, timeoutMs);
  }

  /**
   * Abandons a socket that stopped answering. A dead TCP connection may never fire `onclose`, so
   * detach the handlers, close it best-effort, and reconnect without waiting for the close event.
   */
  private dropSocket(socket: WebSocket): void {
    if (this.ws !== socket) {
      return;
    }
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    this.ws = null;
    this.connectInFlight = false;
    this.clearConnectTimer();
    this.clearHeartbeat();
    try {
      socket.close(4000, 'Heartbeat timeout');
    } catch {
      // Ignore close errors
    }
    if (!this.closed) {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) {
      return;
    }
    this.setState('reconnecting');
    const exp = Math.min(BASE_RECONNECT_MS * 2 ** this.attempt, MAX_RECONNECT_MS);
    const jitter = Math.round(exp * (0.75 + Math.random() * 0.5));
    this.attempt += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, jitter);
  }

  private triggerImmediateReconnect(): void {
    if (this.closed || this.connectInFlight) {
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.probe(this.ws, FOREGROUND_PROBE_TIMEOUT_MS);
      return;
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.attempt = 0;
    void this.connect();
  }

  private async connect(): Promise<void> {
    if (this.closed || this.connectInFlight) {
      return;
    }
    this.connectInFlight = true;
    this.setState(this.hasConnectedOnce ? 'reconnecting' : 'connecting');

    let url: string;
    try {
      url = await this.options.getUrl();
    } catch (error) {
      this.connectInFlight = false;
      if (
        error instanceof AuthApiError &&
        (error.status === 401 || error.status === 403 || error.status === 404)
      ) {
        this.close();
        return;
      }
      this.scheduleReconnect();
      return;
    }

    if (this.closed) {
      this.connectInFlight = false;
      return;
    }

    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.connectInFlight = false;
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      this.dropSocket(socket);
    }, CONNECT_TIMEOUT_MS);

    socket.onopen = () => {
      this.clearConnectTimer();
      this.connectInFlight = false;
      if (this.closed || this.ws !== socket) {
        socket.close(1000, 'Stale socket');
        return;
      }
      const isReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      this.attempt = 0;
      this.setState('connected');
      this.startHeartbeat(socket);
      this.options.onOpen?.(isReconnect);
    };

    socket.onmessage = (event) => {
      if (this.closed || this.ws !== socket) {
        return;
      }
      if (this.pongTimer !== null) {
        clearTimeout(this.pongTimer);
        this.pongTimer = null;
      }
      if (typeof event.data !== 'string' || event.data === 'pong') {
        return;
      }
      try {
        const parsed = JSON.parse(event.data) as TEvent;
        this.options.onEvent(parsed);
      } catch {
        // Ignore malformed frames
      }
    };

    socket.onerror = () => {
      // onclose fires right after onerror and schedules reconnect.
    };

    socket.onclose = () => {
      this.clearConnectTimer();
      this.connectInFlight = false;
      if (this.ws === socket) {
        this.ws = null;
        this.clearHeartbeat();
      }
      if (!this.closed) {
        this.scheduleReconnect();
      }
    };
  }

  private attachLifecycleListeners(): void {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined') {
        const onOnline = () => this.triggerImmediateReconnect();
        const onVisibility = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
            this.triggerImmediateReconnect();
          }
        };
        window.addEventListener('online', onOnline);
        if (typeof document !== 'undefined') {
          document.addEventListener('visibilitychange', onVisibility);
        }
        this.cleanupListeners.push(() => {
          window.removeEventListener('online', onOnline);
          if (typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', onVisibility);
          }
        });
      }
      return;
    }

    const subscription = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (nextState === 'active') {
        this.triggerImmediateReconnect();
      }
    });
    this.cleanupListeners.push(() => subscription.remove());
  }
}
