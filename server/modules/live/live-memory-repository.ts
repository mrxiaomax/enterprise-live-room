import { randomUUID } from 'node:crypto';

import {
  DEFAULT_DANMAKU_CONFIG,
  LiveError,
  type LiveBan,
  type LiveColumn,
  type LiveCompanyAccountOption,
  type LiveCompanyOption,
  type LiveMediaAsset,
  type LiveMessage,
  type LiveOperator,
  type LiveRoom,
  type LiveSensitiveWord,
  type LiveSiteSettings,
  type LiveStreamEvent,
  type LiveStudioToken,
  type LiveViewerSession,
  type LiveWarmupScript,
  type LiveWatchRecord,
  type LiveWechatViewer,
} from './live-types.js';
import type { LiveRepository } from './live-repository.js';

/**
 * 内存仓储实现：
 * 1) 供 Vitest 单元测试高速执行全链路接口测试；
 * 2) 供本机无外部 MySQL 时的验收演示服务使用（接口语义与 MySQL 仓储完全一致）。
 */
export function createMemoryLiveRepository(
  seedCompanies: LiveCompanyOption[] = [],
  seedCompanyAccounts: LiveCompanyAccountOption[] = [],
): LiveRepository {
  let siteSettings: LiveSiteSettings = {
    siteName: '星火企业直播间',
    siteSubtitle: '企业专属高清直播与培训平台',
    logoUrl: null,
    builtinWordsEnabled: true,
    aiModerationEnabled: true,
    aiModerationLevel: 'standard',
    aiModerationRules: '',
    updatedAt: new Date().toISOString(),
  };

  const columns = new Map<string, LiveColumn>();
  const rooms = new Map<string, LiveRoom>();
  const viewerSessions = new Map<string, LiveViewerSession & { revokedAt: string | null; kicked: boolean }>();
  const wechatViewers = new Map<string, LiveWechatViewer>();
  const operators = new Map<string, LiveOperator>();
  const operatorSessions = new Map<string, { operatorId: string; expiresAt: string; revokedAt: string | null }>();
  const messages = new Map<string, LiveMessage>();
  const warmups = new Map<string, LiveWarmupScript>();
  const words = new Map<string, LiveSensitiveWord>();
  const bans = new Map<string, LiveBan>();
  const watchRecords = new Map<string, LiveWatchRecord>();
  const mediaAssets = new Map<string, LiveMediaAsset>();
  const streamEvents = new Map<string, LiveStreamEvent[]>();
  const studioTokens = new Map<string, LiveStudioToken & { tokenHash: string }>();
  const knownCompanies = new Map<string, string>(seedCompanies.map((c) => [c.companyId, c.companyName]));

  return {
    async getSiteSettings() {
      return { ...siteSettings };
    },
    async updateSiteSettings(input) {
      siteSettings = {
        siteName: input.siteName ?? siteSettings.siteName,
        siteSubtitle: input.siteSubtitle ?? siteSettings.siteSubtitle,
        logoUrl: input.logoUrl !== undefined ? input.logoUrl : siteSettings.logoUrl,
        builtinWordsEnabled: input.builtinWordsEnabled !== undefined ? input.builtinWordsEnabled : siteSettings.builtinWordsEnabled,
        aiModerationEnabled: input.aiModerationEnabled !== undefined ? input.aiModerationEnabled : siteSettings.aiModerationEnabled,
        aiModerationLevel: input.aiModerationLevel ?? siteSettings.aiModerationLevel,
        aiModerationRules: input.aiModerationRules !== undefined ? input.aiModerationRules : siteSettings.aiModerationRules,
        updatedAt: new Date().toISOString(),
      };
      return { ...siteSettings };
    },

    async listColumns(includeUnpublished = false) {
      return [...columns.values()]
        .filter((c) => includeUnpublished || c.status === 'published')
        .sort((a, b) => a.sortOrder - b.sortOrder || b.createdAt.localeCompare(a.createdAt))
        .map((c) => ({ ...c }));
    },
    async findColumnById(id) {
      const item = columns.get(id);
      return item ? { ...item } : null;
    },
    async createColumn(input) {
      const now = new Date().toISOString();
      const item: LiveColumn = {
        id: randomUUID(),
        title: input.title,
        description: input.description,
        coverUrl: input.coverUrl,
        sortOrder: input.sortOrder,
        status: input.status,
        createdAt: now,
        updatedAt: now,
      };
      columns.set(item.id, item);
      return { ...item };
    },
    async updateColumn(id, input) {
      const existing = columns.get(id);
      if (!existing) return null;
      const updated: LiveColumn = {
        ...existing,
        title: input.title ?? existing.title,
        description: input.description ?? existing.description,
        coverUrl: input.coverUrl !== undefined ? input.coverUrl : existing.coverUrl,
        sortOrder: input.sortOrder ?? existing.sortOrder,
        status: input.status ?? existing.status,
        updatedAt: new Date().toISOString(),
      };
      columns.set(id, updated);
      return { ...updated };
    },
    async deleteColumn(id) {
      if (!columns.delete(id)) return false;
      for (const room of rooms.values()) {
        if (room.columnId === id) room.columnId = null;
      }
      return true;
    },

    async listRooms(includeDraft = false) {
      return [...rooms.values()]
        .filter((r) => includeDraft || r.status !== 'draft')
        .sort((a, b) => a.sortOrder - b.sortOrder || b.scheduledStartAt.localeCompare(a.scheduledStartAt))
        .map((r) => ({ ...r, allowedCompanyIds: [...r.allowedCompanyIds], danmakuConfig: { ...r.danmakuConfig } }));
    },
    async findRoomById(id) {
      const item = rooms.get(id);
      return item ? { ...item, allowedCompanyIds: [...item.allowedCompanyIds], danmakuConfig: { ...item.danmakuConfig } } : null;
    },
    async findRoomByCode(roomCode) {
      for (const item of rooms.values()) {
        if (item.roomCode === roomCode) {
          return { ...item, allowedCompanyIds: [...item.allowedCompanyIds], danmakuConfig: { ...item.danmakuConfig } };
        }
      }
      return null;
    },
    async findRoomByStreamName(streamName) {
      for (const item of rooms.values()) {
        if (item.streamName === streamName) {
          return { ...item, allowedCompanyIds: [...item.allowedCompanyIds], danmakuConfig: { ...item.danmakuConfig } };
        }
      }
      return null;
    },
    async createRoom(input) {
      for (const existing of rooms.values()) {
        if (existing.roomCode === input.roomCode) {
          throw new LiveError('LIVE_CONFLICT', 409, '该房间号已被占用，请更换房间号');
        }
        if (input.streamName && existing.streamName === input.streamName) {
          throw new LiveError('LIVE_CONFLICT', 409, '该推流名已被占用，请更换推流名');
        }
      }
      const now = new Date().toISOString();
      const item: LiveRoom = {
        id: randomUUID(),
        roomCode: input.roomCode,
        columnId: input.columnId,
        title: input.title,
        speakerName: input.speakerName,
        description: input.description,
        coverUrl: input.coverUrl,
        layoutMode: input.layoutMode,
        streamMode: input.streamMode ?? 'recorded',
        streamAppName: input.streamAppName ?? 'entlive-stream',
        streamName: input.streamName ?? null,
        pushStatus: input.pushStatus ?? 'idle',
        lastPushAt: null,
        lastPushDoneAt: null,
        customFlvUrl: input.customFlvUrl ?? null,
        customHlsUrl: input.customHlsUrl ?? null,
        autoRecordReplay: input.autoRecordReplay ?? true,
        pushDelaySeconds: Math.max(0, Math.min(300, Math.round(input.pushDelaySeconds ?? 0))),
        visibilityMode: input.visibilityMode,
        allowedCompanyIds: [...input.allowedCompanyIds],
        status: input.status,
        scheduledStartAt: input.scheduledStartAt.toISOString(),
        actualStartedAt: null,
        endedAt: null,
        replayEnabled: input.replayEnabled,
        videoSourceType: input.videoSourceType,
        videoUrl: input.videoUrl,
        videoAssetId: input.videoAssetId,
        videoOssKey: input.videoOssKey,
        videoDurationSeconds: input.videoDurationSeconds,
        onlineMultiplier: input.onlineMultiplier,
        onlineBase: input.onlineBase,
        showOnlineCount: input.showOnlineCount,
        likeMultiplier: input.likeMultiplier,
        likeBase: input.likeBase,
        showLikeCount: input.showLikeCount,
        realLikeCount: 0,
        peakRealOnline: 0,
        totalEnterCount: 0,
        globalMute: input.globalMute,
        announcement: input.announcement,
        pinnedMessageId: null,
        danmakuConfig: { ...(input.danmakuConfig ?? DEFAULT_DANMAKU_CONFIG) },
        aiWarmupEnabled: input.aiWarmupEnabled ?? false,
        aiWarmupFrequency: input.aiWarmupFrequency ?? 'low',
        aiWarmupYieldActive: input.aiWarmupYieldActive ?? true,
        sortOrder: input.sortOrder,
        createdAt: now,
        updatedAt: now,
      };
      rooms.set(item.id, item);
      return { ...item, allowedCompanyIds: [...item.allowedCompanyIds], danmakuConfig: { ...item.danmakuConfig } };
    },
    async updateRoom(id, input) {
      const existing = rooms.get(id);
      if (!existing) return null;
      if (input.roomCode && input.roomCode !== existing.roomCode) {
        for (const other of rooms.values()) {
          if (other.id !== id && other.roomCode === input.roomCode) {
            throw new LiveError('LIVE_CONFLICT', 409, '该房间号已被占用，请更换房间号');
          }
        }
      }
      const updated: LiveRoom = {
        ...existing,
        roomCode: input.roomCode ?? existing.roomCode,
        columnId: input.columnId !== undefined ? input.columnId : existing.columnId,
        title: input.title ?? existing.title,
        speakerName: input.speakerName ?? existing.speakerName,
        description: input.description ?? existing.description,
        coverUrl: input.coverUrl !== undefined ? input.coverUrl : existing.coverUrl,
        layoutMode: input.layoutMode ?? existing.layoutMode,
        streamMode: input.streamMode ?? existing.streamMode,
        streamAppName: input.streamAppName ?? existing.streamAppName,
        streamName: input.streamName !== undefined ? input.streamName : existing.streamName,
        pushStatus: input.pushStatus ?? existing.pushStatus,
        lastPushAt: input.lastPushAt !== undefined ? (input.lastPushAt ? input.lastPushAt.toISOString() : null) : existing.lastPushAt,
        lastPushDoneAt: input.lastPushDoneAt !== undefined ? (input.lastPushDoneAt ? input.lastPushDoneAt.toISOString() : null) : existing.lastPushDoneAt,
        customFlvUrl: input.customFlvUrl !== undefined ? input.customFlvUrl : existing.customFlvUrl,
        customHlsUrl: input.customHlsUrl !== undefined ? input.customHlsUrl : existing.customHlsUrl,
        autoRecordReplay: input.autoRecordReplay ?? existing.autoRecordReplay,
        pushDelaySeconds: input.pushDelaySeconds !== undefined
          ? Math.max(0, Math.min(300, Math.round(input.pushDelaySeconds)))
          : existing.pushDelaySeconds,
        visibilityMode: input.visibilityMode ?? existing.visibilityMode,
        allowedCompanyIds: input.allowedCompanyIds ? [...input.allowedCompanyIds] : [...existing.allowedCompanyIds],
        status: input.status ?? existing.status,
        scheduledStartAt: input.scheduledStartAt ? input.scheduledStartAt.toISOString() : existing.scheduledStartAt,
        actualStartedAt: input.actualStartedAt !== undefined ? (input.actualStartedAt ? input.actualStartedAt.toISOString() : null) : existing.actualStartedAt,
        endedAt: input.endedAt !== undefined ? (input.endedAt ? input.endedAt.toISOString() : null) : existing.endedAt,
        replayEnabled: input.replayEnabled ?? existing.replayEnabled,
        videoSourceType: input.videoSourceType ?? existing.videoSourceType,
        videoUrl: input.videoUrl ?? existing.videoUrl,
        videoAssetId: input.videoAssetId !== undefined ? input.videoAssetId : existing.videoAssetId,
        videoOssKey: input.videoOssKey !== undefined ? input.videoOssKey : existing.videoOssKey,
        videoDurationSeconds: input.videoDurationSeconds ?? existing.videoDurationSeconds,
        onlineMultiplier: input.onlineMultiplier ?? existing.onlineMultiplier,
        onlineBase: input.onlineBase ?? existing.onlineBase,
        showOnlineCount: input.showOnlineCount ?? existing.showOnlineCount,
        likeMultiplier: input.likeMultiplier ?? existing.likeMultiplier,
        likeBase: input.likeBase ?? existing.likeBase,
        showLikeCount: input.showLikeCount ?? existing.showLikeCount,
        globalMute: input.globalMute ?? existing.globalMute,
        announcement: input.announcement !== undefined ? input.announcement : existing.announcement,
        pinnedMessageId: input.pinnedMessageId !== undefined ? input.pinnedMessageId : existing.pinnedMessageId,
        danmakuConfig: input.danmakuConfig ? { ...input.danmakuConfig } : { ...existing.danmakuConfig },
        aiWarmupEnabled: input.aiWarmupEnabled ?? existing.aiWarmupEnabled,
        aiWarmupFrequency: input.aiWarmupFrequency ?? existing.aiWarmupFrequency,
        aiWarmupYieldActive: input.aiWarmupYieldActive ?? existing.aiWarmupYieldActive,
        sortOrder: input.sortOrder ?? existing.sortOrder,
        updatedAt: new Date().toISOString(),
      };
      rooms.set(id, updated);
      return { ...updated, allowedCompanyIds: [...updated.allowedCompanyIds], danmakuConfig: { ...updated.danmakuConfig } };
    },
    async deleteRoom(id) {
      if (!rooms.delete(id)) return false;
      for (const [k, m] of messages) if (m.roomId === id) messages.delete(k);
      for (const [k, w] of warmups) if (w.roomId === id) warmups.delete(k);
      for (const [k, wd] of words) if (wd.roomId === id) words.delete(k);
      for (const [k, b] of bans) if (b.roomId === id) bans.delete(k);
      for (const [k, wr] of watchRecords) if (wr.roomId === id) watchRecords.delete(k);
      streamEvents.delete(id);
      for (const [k, st] of studioTokens) if (st.roomId === id) studioTokens.delete(k);
      return true;
    },
    async incrementRoomLike(roomId, delta = 1) {
      const room = rooms.get(roomId);
      if (!room) return 0;
      room.realLikeCount += Math.max(1, Math.min(50, Math.round(delta)));
      return room.realLikeCount;
    },
    async recordRoomEnterAndPeak(roomId, currentRealOnline) {
      const room = rooms.get(roomId);
      if (!room) return;
      room.totalEnterCount += 1;
      if (currentRealOnline > room.peakRealOnline) {
        room.peakRealOnline = currentRealOnline;
      }
    },

    async createViewerSession(input) {
      const session: LiveViewerSession & { revokedAt: string | null; kicked: boolean } = {
        id: randomUUID(),
        viewerUserId: input.viewerUserId,
        username: input.username,
        displayName: input.displayName,
        avatarUrl: input.avatarUrl ?? null,
        companyId: input.companyId,
        companyName: input.companyName,
        accountType: input.accountType,
        expiresAt: input.expiresAt.toISOString(),
        revokedAt: null,
        kicked: false,
      };
      viewerSessions.set(input.tokenHash, session);
      if (input.companyId) {
        knownCompanies.set(input.companyId, input.companyName || `企业 ${input.companyId}`);
      }
      const { revokedAt: _r, kicked: _k, ...publicSession } = session;
      return publicSession;
    },
    async findViewerSession(tokenHash, now) {
      const state = await this.findViewerSessionState(tokenHash, now);
      return state.session;
    },
    async findViewerSessionState(tokenHash, now) {
      const session = viewerSessions.get(tokenHash);
      if (!session || Date.parse(session.expiresAt) <= now.getTime()) {
        return { session: null, kicked: false };
      }
      if (session.revokedAt) {
        return { session: null, kicked: session.kicked };
      }
      const { revokedAt: _r, kicked: _k, ...publicSession } = session;
      return { session: publicSession, kicked: false };
    },
    async revokeViewerSession(tokenHash, now) {
      const session = viewerSessions.get(tokenHash);
      if (session) session.revokedAt = now.toISOString();
    },
    async revokeOtherViewerSessions(viewerUserId, keepSessionId, now) {
      let count = 0;
      const revokedAt = now.toISOString();
      for (const session of viewerSessions.values()) {
        if (session.viewerUserId === viewerUserId && session.id !== keepSessionId && !session.revokedAt) {
          session.revokedAt = revokedAt;
          session.kicked = true;
          count += 1;
        }
      }
      return count;
    },

    async findWechatViewer(appId, openid) {
      const existing = wechatViewers.get(`${appId}:${openid}`);
      return existing ? { ...existing } : null;
    },
    async upsertWechatViewer(input) {
      const key = `${input.appId}:${input.openid}`;
      const existing = wechatViewers.get(key);
      const nowIso = new Date().toISOString();
      const record: LiveWechatViewer = existing
        ? {
            ...existing,
            unionid: input.unionid ?? existing.unionid,
            nickname: input.nickname.trim().slice(0, 120),
            avatarUrl: input.avatarUrl ?? null,
            updatedAt: nowIso,
          }
        : {
            id: randomUUID(),
            appId: input.appId,
            openid: input.openid,
            unionid: input.unionid ?? null,
            nickname: input.nickname.trim().slice(0, 120),
            avatarUrl: input.avatarUrl ?? null,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
      wechatViewers.set(key, record);
      return { ...record };
    },

    async listOperators() {
      return [...operators.values()]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(({ passwordScrypt: _p, ...rest }) => ({ ...rest }));
    },
    async findOperatorById(id) {
      const op = operators.get(id);
      return op ? { ...op } : null;
    },
    async findOperatorByUsername(username) {
      for (const op of operators.values()) {
        if (op.username === username) return { ...op };
      }
      return null;
    },
    async createOperator(input) {
      for (const op of operators.values()) {
        if (op.username === input.username) {
          throw new LiveError('LIVE_CONFLICT', 409, '该场控/助教账号已存在');
        }
      }
      const now = new Date().toISOString();
      const op: LiveOperator = {
        id: randomUUID(),
        username: input.username,
        displayName: input.displayName,
        badgeLabel: input.badgeLabel,
        passwordScrypt: input.passwordScrypt,
        active: true,
        createdAt: now,
        updatedAt: now,
      };
      operators.set(op.id, op);
      const { passwordScrypt: _p, ...rest } = op;
      return rest;
    },
    async updateOperator(id, input) {
      const existing = operators.get(id);
      if (!existing) return null;
      const updated: LiveOperator = {
        ...existing,
        displayName: input.displayName ?? existing.displayName,
        badgeLabel: input.badgeLabel ?? existing.badgeLabel,
        passwordScrypt: input.passwordScrypt ?? existing.passwordScrypt,
        active: input.active ?? existing.active,
        updatedAt: new Date().toISOString(),
      };
      operators.set(id, updated);
      if (input.active === false) {
        for (const sess of operatorSessions.values()) {
          if (sess.operatorId === id) sess.revokedAt = new Date().toISOString();
        }
      }
      const { passwordScrypt: _p, ...rest } = updated;
      return rest;
    },
    async deleteOperator(id) {
      if (!operators.delete(id)) return false;
      for (const [k, s] of operatorSessions) if (s.operatorId === id) operatorSessions.delete(k);
      return true;
    },
    async createOperatorSession(input) {
      operatorSessions.set(input.tokenHash, {
        operatorId: input.operatorId,
        expiresAt: input.expiresAt.toISOString(),
        revokedAt: null,
      });
    },
    async findOperatorSession(tokenHash, now) {
      const sess = operatorSessions.get(tokenHash);
      if (!sess || sess.revokedAt || Date.parse(sess.expiresAt) <= now.getTime()) return null;
      const op = operators.get(sess.operatorId);
      if (!op || !op.active) return null;
      const { passwordScrypt: _p, ...rest } = op;
      return rest;
    },
    async revokeOperatorSession(tokenHash, now) {
      const sess = operatorSessions.get(tokenHash);
      if (sess) sess.revokedAt = now.toISOString();
    },
    async revokeOtherOperatorSessions(operatorId, keepTokenHash, now) {
      let count = 0;
      const revokedAt = now.toISOString();
      for (const [hash, sess] of operatorSessions.entries()) {
        if (sess.operatorId === operatorId && hash !== keepTokenHash && !sess.revokedAt) {
          sess.revokedAt = revokedAt;
          count += 1;
        }
      }
      return count;
    },

    async listMessagesForViewer(roomId, viewerUserId, limit = 120) {
      return [...messages.values()]
        .filter((m) => m.roomId === roomId && (m.status === 'visible' || (m.status === 'shadow_hidden' && m.senderUserId === viewerUserId)))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(-limit)
        .map((m) => ({ ...m, status: 'visible' as const, matchedWords: [] }));
    },
    async listMessagesForConsole(roomId, limit = 200) {
      return [...messages.values()]
        .filter((m) => m.roomId === roomId && m.status !== 'deleted')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(-limit)
        .map((m) => ({ ...m, matchedWords: [...m.matchedWords] }));
    },
    async listViewerMessagesForStats(roomId, limit = 2000) {
      return [...messages.values()]
        .filter((m) => m.roomId === roomId && m.msgType === 'viewer' && m.status !== 'deleted')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(-limit)
        .map((m) => ({ ...m, matchedWords: [...m.matchedWords] }));
    },
    async findMessageById(roomId, messageId) {
      const msg = messages.get(messageId);
      return msg && msg.roomId === roomId ? { ...msg, matchedWords: [...msg.matchedWords] } : null;
    },
    async createMessage(input) {
      const item: LiveMessage = {
        id: randomUUID(),
        roomId: input.roomId,
        msgType: input.msgType,
        senderUserId: input.senderUserId,
        senderUsername: input.senderUsername,
        senderName: input.senderName,
        senderBadge: input.senderBadge,
        senderAvatarUrl: input.senderAvatarUrl ?? null,
        content: input.content,
        status: input.status,
        moderationSource: input.moderationSource ?? null,
        moderationReason: input.moderationReason ?? null,
        matchedWords: [...input.matchedWords],
        createdAt: input.now.toISOString(),
      };
      messages.set(item.id, item);
      return { ...item, matchedWords: [...item.matchedWords] };
    },
    async approveMessage(roomId, messageId) {
      const msg = messages.get(messageId);
      if (!msg || msg.roomId !== roomId || msg.status !== 'shadow_hidden') return null;
      msg.status = 'visible';
      return { ...msg, matchedWords: [...msg.matchedWords] };
    },
    async softDeleteMessage(roomId, messageId) {
      const msg = messages.get(messageId);
      if (!msg || msg.roomId !== roomId || msg.status === 'deleted') return false;
      msg.status = 'deleted';
      return true;
    },
    async hideViewerMessagesInRoom(roomId, viewerUserId) {
      const ids: string[] = [];
      for (const msg of messages.values()) {
        if (msg.roomId === roomId && msg.senderUserId === viewerUserId && msg.status !== 'deleted') {
          msg.status = 'deleted';
          ids.push(msg.id);
        }
      }
      return ids;
    },
    async countRoomMessages(roomId) {
      let visible = 0;
      let shadowHidden = 0;
      for (const msg of messages.values()) {
        if (msg.roomId !== roomId) continue;
        if (msg.status === 'visible') visible += 1;
        if (msg.status === 'shadow_hidden') shadowHidden += 1;
      }
      return { visible, shadowHidden };
    },

    async listWarmupScripts(roomId) {
      return [...warmups.values()]
        .filter((w) => w.roomId === roomId)
        .sort((a, b) => a.triggerSecond - b.triggerSecond || a.createdAt.localeCompare(b.createdAt))
        .map((w) => ({ ...w }));
    },
    async createWarmupScript(input) {
      const item: LiveWarmupScript = {
        id: randomUUID(),
        roomId: input.roomId,
        triggerSecond: input.triggerSecond,
        nickname: input.nickname,
        content: input.content,
        triggeredAt: null,
        createdAt: new Date().toISOString(),
      };
      warmups.set(item.id, item);
      return { ...item };
    },
    async replaceWarmupScripts(roomId, scripts) {
      for (const [k, w] of warmups) if (w.roomId === roomId) warmups.delete(k);
      for (const s of scripts) {
        await this.createWarmupScript({ roomId, ...s });
      }
      return this.listWarmupScripts(roomId);
    },
    async deleteWarmupScript(roomId, scriptId) {
      const item = warmups.get(scriptId);
      if (!item || item.roomId !== roomId) return false;
      return warmups.delete(scriptId);
    },
    async claimDueWarmupScripts(roomId, elapsedSeconds, now) {
      const due = [...warmups.values()]
        .filter((w) => w.roomId === roomId && !w.triggeredAt && w.triggerSecond <= elapsedSeconds)
        .sort((a, b) => a.triggerSecond - b.triggerSecond);
      const claimed: LiveWarmupScript[] = [];
      for (const item of due) {
        item.triggeredAt = now.toISOString();
        claimed.push({ ...item });
      }
      return claimed;
    },
    async resetWarmupTriggers(roomId) {
      for (const w of warmups.values()) {
        if (w.roomId === roomId) w.triggeredAt = null;
      }
    },

    async listSensitiveWords(scope, roomId) {
      return [...words.values()]
        .filter((w) => {
          if (scope === 'global') return w.scope === 'global';
          if (scope === 'room' && roomId) return w.scope === 'room' && w.roomId === roomId;
          return true;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((w) => ({ ...w }));
    },
    async listEffectiveWordsForRoom(roomId) {
      return [...words.values()]
        .filter((w) => w.scope === 'global' || (w.scope === 'room' && w.roomId === roomId))
        .map((w) => w.word);
    },
    async addSensitiveWords(input) {
      const cleaned = [...new Set(input.words.map((w) => w.trim()).filter(Boolean))];
      const created: LiveSensitiveWord[] = [];
      for (const word of cleaned) {
        const item: LiveSensitiveWord = {
          id: randomUUID(),
          scope: input.scope,
          roomId: input.scope === 'room' ? input.roomId : null,
          word,
          createdBy: input.createdBy,
          createdAt: new Date().toISOString(),
        };
        words.set(item.id, item);
        created.push({ ...item });
      }
      return created;
    },
    async deleteSensitiveWord(wordId) {
      return words.delete(wordId);
    },

    async listBans(options) {
      return [...bans.values()]
        .filter((b) => {
          if (options.scope && b.scope !== options.scope) return false;
          if (options.roomId && b.scope !== 'global' && b.roomId !== options.roomId) return false;
          if (options.activeOnly && b.liftedAt !== null) return false;
          return true;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((b) => ({ ...b }));
    },
    async findActiveBanForViewer(viewerUserId, roomId) {
      let kicked: LiveBan | null = null;
      let muted: LiveBan | null = null;
      for (const ban of bans.values()) {
        if (ban.viewerUserId !== viewerUserId || ban.liftedAt !== null) continue;
        if (ban.scope !== 'global' && ban.roomId !== roomId) continue;
        if (ban.banType === 'kick' && !kicked) kicked = { ...ban };
        if (ban.banType === 'mute' && !muted) muted = { ...ban };
      }
      return { kicked, muted };
    },
    async createBan(input) {
      const item: LiveBan = {
        id: randomUUID(),
        scope: input.scope,
        roomId: input.scope === 'room' ? input.roomId : null,
        viewerUserId: input.viewerUserId,
        viewerUsername: input.viewerUsername,
        viewerDisplayName: input.viewerDisplayName,
        banType: input.banType,
        hideHistory: input.hideHistory,
        reason: input.reason,
        createdBy: input.createdBy,
        createdAt: input.now.toISOString(),
        liftedAt: null,
      };
      bans.set(item.id, item);
      return { ...item };
    },
    async liftBan(banId, now) {
      const item = bans.get(banId);
      if (!item) return null;
      if (!item.liftedAt) item.liftedAt = now.toISOString();
      return { ...item };
    },
    async findBanById(banId) {
      const item = bans.get(banId);
      return item ? { ...item } : null;
    },

    async recordViewerEnter(input) {
      const key = `${input.roomId}:${input.viewer.viewerUserId}`;
      const existing = watchRecords.get(key);
      if (existing) {
        existing.enterCount += 1;
        existing.displayName = input.viewer.displayName;
        existing.companyId = input.viewer.companyId;
        existing.companyName = input.viewer.companyName;
        existing.lastHeartbeatAt = input.now.toISOString();
      } else {
        watchRecords.set(key, {
          id: randomUUID(),
          roomId: input.roomId,
          viewerUserId: input.viewer.viewerUserId,
          username: input.viewer.username,
          displayName: input.viewer.displayName,
          companyId: input.viewer.companyId,
          companyName: input.viewer.companyName,
          accountType: input.viewer.accountType,
          enterCount: 1,
          totalWatchSeconds: 0,
          firstEnteredAt: input.now.toISOString(),
          lastHeartbeatAt: input.now.toISOString(),
        });
      }
    },
    async recordViewerHeartbeat(input) {
      const key = `${input.roomId}:${input.viewer.viewerUserId}`;
      const safeDelta = Math.max(0, Math.min(60, Math.round(input.deltaSeconds)));
      const existing = watchRecords.get(key);
      if (existing) {
        existing.totalWatchSeconds += safeDelta;
        existing.lastHeartbeatAt = input.now.toISOString();
      } else {
        watchRecords.set(key, {
          id: randomUUID(),
          roomId: input.roomId,
          viewerUserId: input.viewer.viewerUserId,
          username: input.viewer.username,
          displayName: input.viewer.displayName,
          companyId: input.viewer.companyId,
          companyName: input.viewer.companyName,
          accountType: input.viewer.accountType,
          enterCount: 1,
          totalWatchSeconds: safeDelta,
          firstEnteredAt: input.now.toISOString(),
          lastHeartbeatAt: input.now.toISOString(),
        });
      }
    },
    async listWatchRecords(roomId) {
      return [...watchRecords.values()]
        .filter((r) => r.roomId === roomId)
        .sort((a, b) => b.totalWatchSeconds - a.totalWatchSeconds || b.lastHeartbeatAt.localeCompare(a.lastHeartbeatAt))
        .map((r) => ({ ...r }));
    },

    async createMediaAsset(asset) {
      const created: LiveMediaAsset = { ...asset, createdAt: new Date().toISOString() };
      mediaAssets.set(asset.id, created);
      return { ...created };
    },
    async findMediaAssetById(id) {
      const item = mediaAssets.get(id);
      return item ? { ...item } : null;
    },

    async recordStreamEvent(input) {
      const event: LiveStreamEvent = {
        id: randomUUID(),
        roomId: input.roomId,
        eventType: input.eventType,
        source: input.source,
        payload: { ...input.payload },
        createdAt: input.now.toISOString(),
      };
      const list = streamEvents.get(input.roomId) ?? [];
      list.unshift(event);
      streamEvents.set(input.roomId, list.slice(0, 100));
      return { ...event };
    },
    async listStreamEvents(roomId, limit = 30) {
      return (streamEvents.get(roomId) ?? []).slice(0, limit).map((e) => ({ ...e, payload: { ...e.payload } }));
    },

    async createStudioToken(input) {
      const item: LiveStudioToken & { tokenHash: string } = {
        id: randomUUID(),
        roomId: input.roomId,
        tokenHash: input.tokenHash,
        label: input.label,
        speakerName: input.speakerName,
        expiresAt: input.expiresAt.toISOString(),
        revokedAt: null,
        createdBy: input.createdBy,
        createdAt: input.now.toISOString(),
      };
      studioTokens.set(item.id, item);
      const { tokenHash: _h, ...pub } = item;
      return pub;
    },
    async listStudioTokens(roomId) {
      return [...studioTokens.values()]
        .filter((t) => t.roomId === roomId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(({ tokenHash: _h, ...pub }) => ({ ...pub }));
    },
    async findValidStudioToken(tokenHash, roomId, now) {
      for (const item of studioTokens.values()) {
        if (
          item.tokenHash === tokenHash &&
          item.roomId === roomId &&
          item.revokedAt === null &&
          Date.parse(item.expiresAt) > now.getTime()
        ) {
          const { tokenHash: _h, ...pub } = item;
          return pub;
        }
      }
      return null;
    },
    async revokeStudioToken(roomId, tokenId, now) {
      const item = studioTokens.get(tokenId);
      if (!item || item.roomId !== roomId || item.revokedAt !== null) return false;
      item.revokedAt = now.toISOString();
      return true;
    },

    async listKnownCompanies() {
      return [...knownCompanies.entries()].map(([companyId, companyName]) => ({ companyId, companyName }));
    },

    async listCompanyAccounts(companyIds) {
      const idSet = new Set((companyIds ?? []).map((id) => id.trim()).filter(Boolean));
      const byUsername = new Map<string, LiveCompanyAccountOption>();
      for (const acc of seedCompanyAccounts) {
        if (idSet.size > 0 && !idSet.has(acc.companyId)) continue;
        byUsername.set(acc.username.trim().toLowerCase(), { ...acc });
      }
      for (const session of viewerSessions.values()) {
        if (idSet.size > 0 && (!session.companyId || !idSet.has(session.companyId))) continue;
        const key = session.username.trim().toLowerCase();
        if (!key || byUsername.has(key)) continue;
        byUsername.set(key, {
          accountId: session.viewerUserId,
          username: session.username,
          displayName: session.displayName,
          companyId: session.companyId ?? '',
          companyName: session.companyName,
          accountType: session.accountType,
        });
      }
      return [...byUsername.values()].sort((a, b) => {
        if (a.accountType !== b.accountType) return a.accountType === 'main' ? -1 : 1;
        return a.displayName.localeCompare(b.displayName, 'zh-CN');
      });
    },
  };
}
