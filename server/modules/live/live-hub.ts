import type { ServerResponse } from 'node:http';

export interface LiveSseClient {
  id: string;
  roomId: string;
  kind: 'viewer' | 'console' | 'studio';
  viewerUserId: string | null;
  res: ServerResponse;
}

export interface LiveRelayForwarder {
  start: (mimeType: string, initChunk: Buffer | null) => void;
  write: (chunk: Buffer) => void;
  stop: () => void;
}

export interface LiveBroadcasterLock {
  sessionId: string;
  actorKey: string;
  actorKind: 'super' | 'operator' | 'guest';
  actorId: string;
  displayName: string;
  startedAtMs: number;
  lastActiveAtMs: number;
}

const BROADCASTER_LOCK_TTL_MS = 45_000;

interface LiveRelayRoom {
  mimeType: string;
  delaySeconds: number;
  initChunk: Buffer | null;
  recentChunks: Array<{ seq: number; data: Buffer }>;
  delayedQueue: Array<{ releaseAtMs: number; seq: number; data: Buffer }>;
  flushTimer: ReturnType<typeof setInterval> | null;
  subscribers: Map<string, ServerResponse>;
  forwarder: LiveRelayForwarder | null;
  forwarderStarted: boolean;
}

function formatSseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * 房间级实时事件分发中心（基于 SSE）：
 * - 精确维护每个房间的真实在线观众（按 viewerUserId 去重）；
 * - 区分公共事件（观众 + 控场台）与控场专属事件（自见屏蔽标红告警）；
 * - 支持按单场或全站实时向指定观众下发 kicked 指令并立刻断流。
 */
export class LiveRoomHub {
  private readonly rooms = new Map<string, Map<string, LiveSseClient>>();
  private readonly relays = new Map<string, LiveRelayRoom>();
  private readonly broadcasters = new Map<string, LiveBroadcasterLock>();
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly pingIntervalMs = 20_000) {}

  startHeartbeat(): void {
    if (this.pingTimer || this.pingIntervalMs <= 0) return;
    this.pingTimer = setInterval(() => {
      for (const clients of this.rooms.values()) {
        for (const client of clients.values()) {
          if (client.res.writableEnded || client.res.destroyed) continue;
          try {
            client.res.write(': ping\n\n');
          } catch {
            // 忽略断开的写入，由 close 事件清理
          }
        }
      }
    }, this.pingIntervalMs);
    this.pingTimer.unref?.();
  }

  stop(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    for (const clients of this.rooms.values()) {
      for (const client of clients.values()) {
        if (!client.res.writableEnded) {
          try {
            client.res.end();
          } catch {
            // ignore
          }
        }
      }
    }
    this.rooms.clear();
    for (const roomId of [...this.relays.keys()]) {
      this.clearRelay(roomId);
    }
    this.broadcasters.clear();
  }

  /** 读取当前房间的原始开播锁（不自动删除，供断流自动结束巡检使用） */
  getBroadcasterRaw(roomId: string): LiveBroadcasterLock | null {
    return this.broadcasters.get(roomId) ?? null;
  }

  /** 获取当前房间的有效开播占用锁（超过 45 秒无推流且无演播室连接时自动过期防死锁） */
  getActiveBroadcaster(roomId: string, nowMs = Date.now()): LiveBroadcasterLock | null {
    const lock = this.broadcasters.get(roomId);
    if (!lock) return null;
    if (nowMs - lock.lastActiveAtMs > BROADCASTER_LOCK_TTL_MS && !this.hasActiveStudio(roomId)) {
      this.broadcasters.delete(roomId);
      return null;
    }
    return lock;
  }

  /** 尝试获取或续期房间开播锁；被他人占用时，除非 force=true 否则拒绝 */
  acquireBroadcaster(
    roomId: string,
    candidate: Omit<LiveBroadcasterLock, 'startedAtMs' | 'lastActiveAtMs'>,
    options: { force?: boolean; nowMs?: number } = {},
  ): { ok: true; lock: LiveBroadcasterLock; replaced: LiveBroadcasterLock | null } | { ok: false; holder: LiveBroadcasterLock } {
    const nowMs = options.nowMs ?? Date.now();
    const existing = this.getActiveBroadcaster(roomId, nowMs);
    if (existing) {
      const sameOwner = existing.sessionId === candidate.sessionId || existing.actorKey === candidate.actorKey;
      if (!sameOwner && !options.force) {
        return { ok: false, holder: existing };
      }
      const nextLock: LiveBroadcasterLock = {
        ...candidate,
        startedAtMs: sameOwner ? existing.startedAtMs : nowMs,
        lastActiveAtMs: nowMs,
      };
      this.broadcasters.set(roomId, nextLock);
      if (!sameOwner && options.force) {
        this.sendToStudio(roomId, 'studio_takeover', {
          room_id: roomId,
          new_session_id: candidate.sessionId,
          by_display_name: candidate.displayName,
          message: `当前直播间已被「${candidate.displayName}」接管开播，您的推流已自动停止`,
        });
      }
      return { ok: true, lock: nextLock, replaced: sameOwner ? null : existing };
    }
    const nextLock: LiveBroadcasterLock = {
      ...candidate,
      startedAtMs: nowMs,
      lastActiveAtMs: nowMs,
    };
    this.broadcasters.set(roomId, nextLock);
    return { ok: true, lock: nextLock, replaced: null };
  }

  /** 推流分片抵达时刷新锁活跃时间；若已被另一演播室会话接管则返回 false */
  touchBroadcaster(roomId: string, sessionId?: string | null, nowMs = Date.now()): boolean {
    const lock = this.broadcasters.get(roomId);
    if (!lock) return true;
    if (sessionId && lock.sessionId !== sessionId) {
      return false;
    }
    lock.lastActiveAtMs = nowMs;
    return true;
  }

  /** 释放房间开播锁 */
  releaseBroadcaster(roomId: string, sessionId?: string | null): void {
    const lock = this.broadcasters.get(roomId);
    if (!lock) return;
    if (sessionId && lock.sessionId !== sessionId) return;
    this.broadcasters.delete(roomId);
  }

  /** 重置并清空某房间的 HTTP 实时媒体中继流（开播/停播时调用） */
  clearRelay(roomId: string): void {
    const relay = this.relays.get(roomId);
    if (!relay) return;
    if (relay.flushTimer) {
      clearInterval(relay.flushTimer);
      relay.flushTimer = null;
    }
    relay.delayedQueue = [];
    if (relay.forwarder) {
      try {
        relay.forwarder.stop();
      } catch {
        // ignore
      }
      relay.forwarder = null;
      relay.forwarderStarted = false;
    }
    for (const res of relay.subscribers.values()) {
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    }
    relay.subscribers.clear();
    this.relays.delete(roomId);
  }

  private emitRelayChunk(relay: LiveRelayRoom, seq: number, data: Buffer): void {
    relay.recentChunks.push({ seq, data });
    // 仅保留最近 10 个 250ms 分片（约 2.5 秒），大幅压低新进观众启动延迟的同时确保命中关键帧
    if (relay.recentChunks.length > 10) {
      relay.recentChunks.splice(0, relay.recentChunks.length - 10);
    }
    if (relay.forwarder) {
      try {
        if (!relay.forwarderStarted) {
          relay.forwarderStarted = true;
          relay.forwarder.start(relay.mimeType, relay.initChunk);
        }
        relay.forwarder.write(data);
      } catch {
        // ignore forwarder errors so HTTP subscribers remain unaffected
      }
    }
    for (const [subId, res] of [...relay.subscribers.entries()]) {
      if (res.writableEnded || res.destroyed) {
        relay.subscribers.delete(subId);
        continue;
      }
      try {
        res.write(data);
      } catch {
        relay.subscribers.delete(subId);
      }
    }
  }

  private ensureRelayFlushTimer(relay: LiveRelayRoom): void {
    if (relay.flushTimer) return;
    relay.flushTimer = setInterval(() => {
      const nowMs = Date.now();
      while (relay.delayedQueue.length > 0 && relay.delayedQueue[0]!.releaseAtMs <= nowMs) {
        const next = relay.delayedQueue.shift()!;
        this.emitRelayChunk(relay, next.seq, next.data);
      }
      if (relay.delayedQueue.length === 0 && relay.flushTimer) {
        clearInterval(relay.flushTimer);
        relay.flushTimer = null;
      }
    }, 100);
    relay.flushTimer.unref?.();
  }

  /** 动态调整当前房间的推流延迟时长（秒） */
  setRelayDelay(roomId: string, delaySeconds: number): void {
    const safeDelay = Math.max(0, Math.min(300, Math.round(delaySeconds || 0)));
    const relay = this.relays.get(roomId);
    if (!relay) return;
    relay.delaySeconds = safeDelay;
    if (safeDelay === 0 && relay.delayedQueue.length > 0) {
      // 切回 0 秒极速时只保留最新关键帧前沿并释放，避免把 30 秒旧队列一次性灌给观众造成堆积
      const tail = relay.delayedQueue.splice(-6);
      relay.delayedQueue = [];
      for (const item of tail) {
        this.emitRelayChunk(relay, item.seq, item.data);
      }
    }
  }

  /** 紧急清空尚未发出给观众的延迟缓冲区（安全垫播纠错） */
  purgeDelayedQueue(roomId: string): number {
    const relay = this.relays.get(roomId);
    if (!relay) return 0;
    const dropped = relay.delayedQueue.length;
    relay.delayedQueue = [];
    return dropped;
  }

  /** 接收开播台推来的实时 WebM 分片；支持 0 秒极速直推、N 秒延迟推流缓冲与可选服务端 RTMP 转推 */
  pushRelayChunk(
    roomId: string,
    seq: number,
    mimeType: string,
    data: Buffer,
    delaySeconds = 0,
    forwarder?: LiveRelayForwarder | null,
  ): number {
    const safeDelay = Math.max(0, Math.min(300, Math.round(delaySeconds || 0)));
    let relay = this.relays.get(roomId);
    if (!relay || seq === 0) {
      if (relay && seq === 0) {
        this.clearRelay(roomId);
      }
      relay = {
        mimeType: mimeType || 'video/webm;codecs=h264,opus',
        delaySeconds: safeDelay,
        initChunk: null,
        recentChunks: [],
        delayedQueue: [],
        flushTimer: null,
        subscribers: new Map(),
        forwarder: forwarder ?? null,
        forwarderStarted: false,
      };
      this.relays.set(roomId, relay);
    } else {
      relay.delaySeconds = safeDelay;
      if (forwarder && !relay.forwarder) {
        relay.forwarder = forwarder;
      }
    }

    if (seq === 0 || !relay.initChunk) {
      relay.initChunk = data;
      relay.mimeType = mimeType || relay.mimeType;
      // 初始化头不延迟，保证观众随时可以连上等待画面
      return relay.subscribers.size;
    }

    if (relay.delaySeconds > 0) {
      relay.delayedQueue.push({
        releaseAtMs: Date.now() + relay.delaySeconds * 1000,
        seq,
        data,
      });
      this.ensureRelayFlushTimer(relay);
      return relay.subscribers.size;
    }

    this.emitRelayChunk(relay, seq, data);
    return relay.subscribers.size;
  }

  getRelayInfo(roomId: string): { active: boolean; mimeType: string; delaySeconds: number; bufferedCount: number } {
    const relay = this.relays.get(roomId);
    return {
      active: Boolean(relay && relay.initChunk),
      mimeType: relay?.mimeType ?? 'video/webm;codecs=h264,opus',
      delaySeconds: relay?.delaySeconds ?? 0,
      bufferedCount: relay?.delayedQueue.length ?? 0,
    };
  }

  /** 订阅某房间的 HTTP 实时中继流：立即发送初始化头 + 最近几秒关键帧缓冲，再持续推送新分片 */
  subscribeRelay(roomId: string, subscriberId: string, res: ServerResponse): boolean {
    const relay = this.relays.get(roomId);
    if (!relay || !relay.initChunk) return false;
    try {
      res.write(relay.initChunk);
      for (const item of relay.recentChunks) {
        if (res.writableEnded || res.destroyed) return false;
        res.write(item.data);
      }
    } catch {
      return false;
    }
    relay.subscribers.set(subscriberId, res);
    return true;
  }

  unsubscribeRelay(roomId: string, subscriberId: string): void {
    const relay = this.relays.get(roomId);
    if (!relay) return;
    relay.subscribers.delete(subscriberId);
  }

  addClient(client: LiveSseClient): number {
    this.startHeartbeat();
    let bucket = this.rooms.get(client.roomId);
    if (!bucket) {
      bucket = new Map();
      this.rooms.set(client.roomId, bucket);
    }
    bucket.set(client.id, client);
    return this.getRealOnlineCount(client.roomId);
  }

  removeClient(roomId: string, clientId: string): number {
    const bucket = this.rooms.get(roomId);
    if (!bucket) return 0;
    bucket.delete(clientId);
    if (bucket.size === 0) {
      this.rooms.delete(roomId);
      return 0;
    }
    return this.getRealOnlineCount(roomId);
  }

  getRealOnlineCount(roomId: string): number {
    const bucket = this.rooms.get(roomId);
    if (!bucket) return 0;
    const uniqueViewers = new Set<string>();
    for (const client of bucket.values()) {
      if (client.kind === 'viewer' && client.viewerUserId) {
        uniqueViewers.add(client.viewerUserId);
      }
    }
    return uniqueViewers.size;
  }

  getActiveRoomIds(): string[] {
    return [...this.rooms.keys()];
  }

  sendToClient(client: LiveSseClient, event: string, data: unknown): void {
    if (client.res.writableEnded || client.res.destroyed) return;
    try {
      client.res.write(formatSseFrame(event, data));
    } catch {
      // ignore closed socket
    }
  }

  broadcastPublic(roomId: string, event: string, data: unknown): void {
    const bucket = this.rooms.get(roomId);
    if (!bucket) return;
    const frame = formatSseFrame(event, data);
    for (const client of bucket.values()) {
      if (client.res.writableEnded || client.res.destroyed) continue;
      try {
        client.res.write(frame);
      } catch {
        // ignore
      }
    }
  }

  broadcastConsoleOnly(roomId: string, event: string, data: unknown): void {
    const bucket = this.rooms.get(roomId);
    if (!bucket) return;
    const frame = formatSseFrame(event, data);
    for (const client of bucket.values()) {
      if (client.kind !== 'console') continue;
      if (client.res.writableEnded || client.res.destroyed) continue;
      try {
        client.res.write(frame);
      } catch {
        // ignore
      }
    }
  }

  hasActiveStudio(roomId: string): boolean {
    const bucket = this.rooms.get(roomId);
    if (!bucket) return false;
    for (const client of bucket.values()) {
      if (client.kind === 'studio' && !client.res.writableEnded && !client.res.destroyed) {
        return true;
      }
    }
    return false;
  }

  sendToStudio(roomId: string, event: string, data: unknown): number {
    const bucket = this.rooms.get(roomId);
    if (!bucket) return 0;
    const frame = formatSseFrame(event, data);
    let sent = 0;
    for (const client of bucket.values()) {
      if (client.kind !== 'studio') continue;
      if (client.res.writableEnded || client.res.destroyed) continue;
      try {
        client.res.write(frame);
        sent += 1;
      } catch {
        // ignore
      }
    }
    return sent;
  }

  sendToClientById(roomId: string, clientId: string, event: string, data: unknown): boolean {
    const bucket = this.rooms.get(roomId);
    if (!bucket) return false;
    const client = bucket.get(clientId);
    if (!client || client.res.writableEnded || client.res.destroyed) return false;
    try {
      client.res.write(formatSseFrame(event, data));
      return true;
    } catch {
      return false;
    }
  }

  /** 向指定观众实时下发踢出指令并断开 SSE（roomId=null 时踢出全部直播间） */
  kickViewer(
    viewerUserId: string,
    roomId: string | null,
    reason: string,
    code = 'LIVE_ROOM_KICKED',
  ): number {
    const targetRoomIds = roomId ? [roomId] : [...this.rooms.keys()];
    let kickedCount = 0;
    const frame = formatSseFrame('kicked', {
      code,
      room_id: roomId,
      reason: reason || '您已被移出直播间',
    });
    for (const currentRoomId of targetRoomIds) {
      const bucket = this.rooms.get(currentRoomId);
      if (!bucket) continue;
      for (const client of [...bucket.values()]) {
        if (client.kind !== 'viewer' || client.viewerUserId !== viewerUserId) continue;
        kickedCount += 1;
        bucket.delete(client.id);
        try {
          if (!client.res.writableEnded && !client.res.destroyed) {
            client.res.write(frame);
            client.res.end();
          }
        } catch {
          // ignore
        }
      }
      if (bucket.size === 0) {
        this.rooms.delete(currentRoomId);
      }
    }
    return kickedCount;
  }
}
