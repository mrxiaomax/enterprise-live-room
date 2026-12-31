import { randomUUID } from 'node:crypto';

import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise';

import {
  DEFAULT_DANMAKU_CONFIG,
  LiveError,
  parseDanmakuConfig,
  type DanmakuConfig,
  type LiveAccountType,
  type LiveAiModerationLevel,
  type LiveAiWarmupFrequency,
  type LiveBan,
  type LiveBanType,
  type LiveColumn,
  type LiveCompanyAccountOption,
  type LiveCompanyOption,
  type LiveLayoutMode,
  type LiveMediaAsset,
  type LiveMessage,
  type LiveMessageStatus,
  type LiveMessageType,
  type LiveModerationSource,
  type LiveOperator,
  type LivePushStatus,
  type LiveRoom,
  type LiveRoomStatus,
  type LiveScope,
  type LiveSensitiveWord,
  type LiveSiteSettings,
  type LiveStreamEvent,
  type LiveStreamMode,
  type LiveStudioToken,
  type LiveVideoSourceType,
  type LiveViewerSession,
  type LiveVisibilityMode,
  type LiveWarmupScript,
  type LiveWatchRecord,
  type LiveWechatViewer,
} from './live-types.js';

function normalizeAvatarUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() || null;
  return trimmed && trimmed.length <= 512 ? trimmed : null;
}

export interface CreateLiveRoomInput {
  roomCode: string;
  columnId: string | null;
  title: string;
  speakerName: string;
  description: string;
  coverUrl: string | null;
  layoutMode: LiveLayoutMode;
  streamMode?: LiveStreamMode;
  streamAppName?: string;
  streamName?: string | null;
  pushStatus?: LivePushStatus;
  customFlvUrl?: string | null;
  customHlsUrl?: string | null;
  autoRecordReplay?: boolean;
  pushDelaySeconds?: number;
  visibilityMode: LiveVisibilityMode;
  allowedCompanyIds: string[];
  status: LiveRoomStatus;
  scheduledStartAt: Date;
  replayEnabled: boolean;
  videoSourceType: LiveVideoSourceType;
  videoUrl: string;
  videoAssetId: string | null;
  videoOssKey: string | null;
  videoDurationSeconds: number;
  onlineMultiplier: number;
  onlineBase: number;
  showOnlineCount: boolean;
  likeMultiplier: number;
  likeBase: number;
  showLikeCount: boolean;
  globalMute: boolean;
  announcement: string;
  danmakuConfig: DanmakuConfig;
  aiWarmupEnabled?: boolean;
  aiWarmupFrequency?: LiveAiWarmupFrequency;
  aiWarmupYieldActive?: boolean;
  sortOrder: number;
}

export interface UpdateLiveRoomInput {
  roomCode?: string;
  columnId?: string | null;
  title?: string;
  speakerName?: string;
  description?: string;
  coverUrl?: string | null;
  layoutMode?: LiveLayoutMode;
  streamMode?: LiveStreamMode;
  streamAppName?: string;
  streamName?: string | null;
  pushStatus?: LivePushStatus;
  lastPushAt?: Date | null;
  lastPushDoneAt?: Date | null;
  customFlvUrl?: string | null;
  customHlsUrl?: string | null;
  autoRecordReplay?: boolean;
  pushDelaySeconds?: number;
  visibilityMode?: LiveVisibilityMode;
  allowedCompanyIds?: string[];
  status?: LiveRoomStatus;
  scheduledStartAt?: Date;
  actualStartedAt?: Date | null;
  endedAt?: Date | null;
  replayEnabled?: boolean;
  videoSourceType?: LiveVideoSourceType;
  videoUrl?: string;
  videoAssetId?: string | null;
  videoOssKey?: string | null;
  videoDurationSeconds?: number;
  onlineMultiplier?: number;
  onlineBase?: number;
  showOnlineCount?: boolean;
  likeMultiplier?: number;
  likeBase?: number;
  showLikeCount?: boolean;
  globalMute?: boolean;
  announcement?: string;
  pinnedMessageId?: string | null;
  danmakuConfig?: DanmakuConfig;
  aiWarmupEnabled?: boolean;
  aiWarmupFrequency?: LiveAiWarmupFrequency;
  aiWarmupYieldActive?: boolean;
  sortOrder?: number;
}

export interface LiveRepository {
  // Site settings
  getSiteSettings(): Promise<LiveSiteSettings>;
  updateSiteSettings(input: {
    siteName?: string;
    siteSubtitle?: string;
    logoUrl?: string | null;
    builtinWordsEnabled?: boolean;
    aiModerationEnabled?: boolean;
    aiModerationLevel?: LiveAiModerationLevel;
    aiModerationRules?: string;
  }): Promise<LiveSiteSettings>;

  // Columns
  listColumns(includeUnpublished?: boolean): Promise<LiveColumn[]>;
  findColumnById(id: string): Promise<LiveColumn | null>;
  createColumn(input: {
    title: string;
    description: string;
    coverUrl: string | null;
    sortOrder: number;
    status: 'draft' | 'published' | 'archived';
  }): Promise<LiveColumn>;
  updateColumn(
    id: string,
    input: Partial<{
      title: string;
      description: string;
      coverUrl: string | null;
      sortOrder: number;
      status: 'draft' | 'published' | 'archived';
    }>,
  ): Promise<LiveColumn | null>;
  deleteColumn(id: string): Promise<boolean>;

  // Rooms
  listRooms(includeDraft?: boolean): Promise<LiveRoom[]>;
  findRoomById(id: string): Promise<LiveRoom | null>;
  findRoomByCode(roomCode: string): Promise<LiveRoom | null>;
  findRoomByStreamName(streamName: string): Promise<LiveRoom | null>;
  createRoom(input: CreateLiveRoomInput): Promise<LiveRoom>;
  updateRoom(id: string, input: UpdateLiveRoomInput): Promise<LiveRoom | null>;
  deleteRoom(id: string): Promise<boolean>;
  incrementRoomLike(roomId: string, delta?: number): Promise<number>;
  recordRoomEnterAndPeak(roomId: string, currentRealOnline: number): Promise<void>;

  // Viewer sessions
  createViewerSession(input: {
    tokenHash: string;
    viewerUserId: string;
    username: string;
    displayName: string;
    avatarUrl?: string | null;
    companyId: string | null;
    companyName: string;
    accountType: LiveAccountType;
    expiresAt: Date;
  }): Promise<LiveViewerSession>;
  findViewerSession(tokenHash: string, now: Date): Promise<LiveViewerSession | null>;
  findViewerSessionState(
    tokenHash: string,
    now: Date,
  ): Promise<{ session: LiveViewerSession | null; kicked: boolean }>;
  revokeViewerSession(tokenHash: string, now: Date): Promise<void>;
  revokeOtherViewerSessions(viewerUserId: string, keepSessionId: string, now: Date): Promise<number>;

  // WeChat Mini Program viewers (三期外部微信观众永久授权档案)
  findWechatViewer(appId: string, openid: string): Promise<LiveWechatViewer | null>;
  upsertWechatViewer(input: {
    appId: string;
    openid: string;
    unionid?: string | null;
    nickname: string;
    avatarUrl: string | null;
  }): Promise<LiveWechatViewer>;

  // Operators (场控 / 助教)
  listOperators(): Promise<LiveOperator[]>;
  findOperatorById(id: string): Promise<LiveOperator | null>;
  findOperatorByUsername(username: string): Promise<LiveOperator | null>;
  createOperator(input: {
    username: string;
    displayName: string;
    badgeLabel: '主持人' | '助教';
    passwordScrypt: string;
  }): Promise<LiveOperator>;
  updateOperator(
    id: string,
    input: Partial<{
      displayName: string;
      badgeLabel: '主持人' | '助教';
      passwordScrypt: string;
      active: boolean;
    }>,
  ): Promise<LiveOperator | null>;
  deleteOperator(id: string): Promise<boolean>;
  createOperatorSession(input: {
    tokenHash: string;
    operatorId: string;
    expiresAt: Date;
  }): Promise<void>;
  findOperatorSession(tokenHash: string, now: Date): Promise<LiveOperator | null>;
  revokeOperatorSession(tokenHash: string, now: Date): Promise<void>;
  revokeOtherOperatorSessions(operatorId: string, keepTokenHash: string, now: Date): Promise<number>;

  // Messages
  listMessagesForViewer(roomId: string, viewerUserId: string, limit?: number): Promise<LiveMessage[]>;
  listMessagesForConsole(roomId: string, limit?: number): Promise<LiveMessage[]>;
  listViewerMessagesForStats(roomId: string, limit?: number): Promise<LiveMessage[]>;
  findMessageById(roomId: string, messageId: string): Promise<LiveMessage | null>;
  createMessage(input: {
    roomId: string;
    msgType: LiveMessageType;
    senderUserId: string | null;
    senderUsername: string | null;
    senderName: string;
    senderBadge: string | null;
    senderAvatarUrl?: string | null;
    content: string;
    status: LiveMessageStatus;
    moderationSource?: LiveModerationSource | null;
    moderationReason?: string | null;
    matchedWords: string[];
    now: Date;
  }): Promise<LiveMessage>;
  approveMessage(roomId: string, messageId: string): Promise<LiveMessage | null>;
  softDeleteMessage(roomId: string, messageId: string): Promise<boolean>;
  hideViewerMessagesInRoom(roomId: string, viewerUserId: string): Promise<string[]>;
  countRoomMessages(roomId: string): Promise<{ visible: number; shadowHidden: number }>;

  // Warmup scripts
  listWarmupScripts(roomId: string): Promise<LiveWarmupScript[]>;
  createWarmupScript(input: {
    roomId: string;
    triggerSecond: number;
    nickname: string;
    content: string;
  }): Promise<LiveWarmupScript>;
  replaceWarmupScripts(
    roomId: string,
    scripts: Array<{ triggerSecond: number; nickname: string; content: string }>,
  ): Promise<LiveWarmupScript[]>;
  deleteWarmupScript(roomId: string, scriptId: string): Promise<boolean>;
  claimDueWarmupScripts(roomId: string, elapsedSeconds: number, now: Date): Promise<LiveWarmupScript[]>;
  resetWarmupTriggers(roomId: string): Promise<void>;

  // Sensitive words
  listSensitiveWords(scope?: LiveScope, roomId?: string | null): Promise<LiveSensitiveWord[]>;
  listEffectiveWordsForRoom(roomId: string): Promise<string[]>;
  addSensitiveWords(input: {
    scope: LiveScope;
    roomId: string | null;
    words: string[];
    createdBy: string | null;
  }): Promise<LiveSensitiveWord[]>;
  deleteSensitiveWord(wordId: string): Promise<boolean>;

  // Bans
  listBans(options: { scope?: LiveScope; roomId?: string | null; activeOnly?: boolean }): Promise<LiveBan[]>;
  findActiveBanForViewer(
    viewerUserId: string,
    roomId: string,
  ): Promise<{ kicked: LiveBan | null; muted: LiveBan | null }>;
  createBan(input: {
    scope: LiveScope;
    roomId: string | null;
    viewerUserId: string;
    viewerUsername: string;
    viewerDisplayName: string;
    banType: LiveBanType;
    hideHistory: boolean;
    reason: string;
    createdBy: string | null;
    now: Date;
  }): Promise<LiveBan>;
  liftBan(banId: string, now: Date): Promise<LiveBan | null>;
  findBanById(banId: string): Promise<LiveBan | null>;

  // Watch records
  recordViewerEnter(input: {
    roomId: string;
    viewer: Pick<LiveViewerSession, 'viewerUserId' | 'username' | 'displayName' | 'companyId' | 'companyName' | 'accountType'>;
    now: Date;
  }): Promise<void>;
  recordViewerHeartbeat(input: {
    roomId: string;
    viewer: Pick<LiveViewerSession, 'viewerUserId' | 'username' | 'displayName' | 'companyId' | 'companyName' | 'accountType'>;
    deltaSeconds: number;
    now: Date;
  }): Promise<void>;
  listWatchRecords(roomId: string): Promise<LiveWatchRecord[]>;

  // Media assets
  createMediaAsset(asset: Omit<LiveMediaAsset, 'createdAt'>): Promise<LiveMediaAsset>;
  findMediaAssetById(id: string): Promise<LiveMediaAsset | null>;

  // Stream events (OBS / 阿里云直播推流与录制回调审计)
  recordStreamEvent(input: {
    roomId: string;
    eventType: LiveStreamEvent['eventType'];
    source: LiveStreamEvent['source'];
    payload: Record<string, unknown>;
    now: Date;
  }): Promise<LiveStreamEvent>;
  listStreamEvents(roomId: string, limit?: number): Promise<LiveStreamEvent[]>;

  // Studio guest lecturer tokens (特邀讲师专属开播链接)
  createStudioToken(input: {
    roomId: string;
    tokenHash: string;
    label: string;
    speakerName: string;
    expiresAt: Date;
    createdBy: string | null;
    now: Date;
  }): Promise<LiveStudioToken>;
  listStudioTokens(roomId: string): Promise<LiveStudioToken[]>;
  findValidStudioToken(tokenHash: string, roomId: string, now: Date): Promise<LiveStudioToken | null>;
  revokeStudioToken(roomId: string, tokenId: string, now: Date): Promise<boolean>;

  // Known companies & internal company accounts
  listKnownCompanies(): Promise<LiveCompanyOption[]>;
  listCompanyAccounts(companyIds?: readonly string[]): Promise<LiveCompanyAccountOption[]>;
}

function iso(value: Date | string | null | undefined): string {
  if (!value) return new Date().toISOString();
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((v) => String(v)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function toMySqlDate(date: Date): Date {
  return date;
}

interface SiteRow extends RowDataPacket {
  site_name: string;
  site_subtitle: string;
  logo_url: string | null;
  builtin_words_enabled: number;
  ai_moderation_enabled?: number;
  ai_moderation_level?: string;
  ai_moderation_rules?: string | null;
  updated_at: Date;
}

interface ColumnRow extends RowDataPacket {
  id: string;
  title: string;
  description: string | null;
  cover_url: string | null;
  sort_order: number;
  status: 'draft' | 'published' | 'archived';
  created_at: Date;
  updated_at: Date;
}

interface RoomRow extends RowDataPacket {
  id: string;
  room_code: string;
  column_id: string | null;
  title: string;
  speaker_name: string;
  description: string | null;
  cover_url: string | null;
  layout_mode: LiveLayoutMode;
  stream_mode?: LiveStreamMode;
  stream_app_name?: string;
  stream_name?: string | null;
  push_status?: LivePushStatus;
  last_push_at?: Date | null;
  last_push_done_at?: Date | null;
  custom_flv_url?: string | null;
  custom_hls_url?: string | null;
  auto_record_replay?: number;
  push_delay_seconds?: number;
  visibility_mode: LiveVisibilityMode;
  allowed_company_ids_json: string | null;
  status: LiveRoomStatus;
  scheduled_start_at: Date;
  actual_started_at: Date | null;
  ended_at: Date | null;
  replay_enabled: number;
  video_source_type: LiveVideoSourceType;
  video_url: string;
  video_asset_id: string | null;
  video_oss_key: string | null;
  video_duration_seconds: number;
  online_multiplier: number;
  online_base: number;
  show_online_count: number;
  like_multiplier: number;
  like_base: number;
  show_like_count: number;
  real_like_count: number;
  peak_real_online: number;
  total_enter_count: number;
  global_mute: number;
  announcement: string | null;
  pinned_message_id: string | null;
  danmaku_config_json: string | null;
  ai_warmup_enabled?: number;
  ai_warmup_frequency?: string;
  ai_warmup_yield_active?: number;
  sort_order: number;
  created_at: Date;
  updated_at: Date;
}

interface ViewerSessionRow extends RowDataPacket {
  id: string;
  viewer_user_id: string;
  username: string;
  display_name: string;
  avatar_url?: string | null;
  company_id: string | null;
  company_name: string;
  account_type: LiveAccountType;
  expires_at: Date;
}

interface WechatViewerRow extends RowDataPacket {
  id: string;
  app_id: string;
  openid: string;
  unionid: string | null;
  nickname: string;
  avatar_url: string | null;
  created_at: Date;
  updated_at: Date;
}

interface OperatorRow extends RowDataPacket {
  id: string;
  username: string;
  display_name: string;
  badge_label: '主持人' | '助教';
  password_scrypt: string;
  active: number;
  created_at: Date;
  updated_at: Date;
}

interface MessageRow extends RowDataPacket {
  id: string;
  room_id: string;
  msg_type: LiveMessageType;
  sender_user_id: string | null;
  sender_username: string | null;
  sender_name: string;
  sender_badge: string | null;
  sender_avatar_url?: string | null;
  content: string;
  status: LiveMessageStatus;
  moderation_source?: string | null;
  moderation_reason?: string | null;
  matched_words_json: string | null;
  created_at: Date;
}

interface WarmupRow extends RowDataPacket {
  id: string;
  room_id: string;
  trigger_second: number;
  nickname: string;
  content: string;
  triggered_at: Date | null;
  created_at: Date;
}

interface WordRow extends RowDataPacket {
  id: string;
  scope: LiveScope;
  room_id: string | null;
  word: string;
  created_by: string | null;
  created_at: Date;
}

interface BanRow extends RowDataPacket {
  id: string;
  scope: LiveScope;
  room_id: string | null;
  viewer_user_id: string;
  viewer_username: string;
  viewer_display_name: string;
  ban_type: LiveBanType;
  hide_history: number;
  reason: string;
  created_by: string | null;
  created_at: Date;
  lifted_at: Date | null;
}

interface WatchRow extends RowDataPacket {
  id: string;
  room_id: string;
  viewer_user_id: string;
  username: string;
  display_name: string;
  company_id: string | null;
  company_name: string;
  account_type: LiveAccountType;
  enter_count: number;
  total_watch_seconds: number;
  first_entered_at: Date;
  last_heartbeat_at: Date;
}

interface MediaRow extends RowDataPacket {
  id: string;
  kind: 'video' | 'image';
  storage_provider: 'local' | 'oss';
  oss_key: string | null;
  storage_key: string;
  public_url: string;
  mime_type: string;
  size_bytes: number;
  duration_seconds: number | null;
  created_at: Date;
}

function mapColumn(row: ColumnRow): LiveColumn {
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? '',
    coverUrl: row.cover_url ?? null,
    sortOrder: Number(row.sort_order ?? 0),
    status: row.status,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapRoom(row: RoomRow): LiveRoom {
  return {
    id: row.id,
    roomCode: row.room_code,
    columnId: row.column_id ?? null,
    title: row.title,
    speakerName: row.speaker_name ?? '',
    description: row.description ?? '',
    coverUrl: row.cover_url ?? null,
    layoutMode: row.layout_mode === 'portrait' ? 'portrait' : 'landscape',
    streamMode: row.stream_mode === 'rtmp' ? 'rtmp' : 'recorded',
    streamAppName: row.stream_app_name || 'entlive-stream',
    streamName: row.stream_name ?? null,
    pushStatus:
      row.push_status === 'pushing' || row.push_status === 'interrupted' || row.push_status === 'ended'
        ? row.push_status
        : 'idle',
    lastPushAt: isoOrNull(row.last_push_at),
    lastPushDoneAt: isoOrNull(row.last_push_done_at),
    customFlvUrl: row.custom_flv_url ?? null,
    customHlsUrl: row.custom_hls_url ?? null,
    autoRecordReplay: row.auto_record_replay === undefined ? true : Boolean(row.auto_record_replay),
    pushDelaySeconds: Math.max(0, Math.min(300, Number(row.push_delay_seconds ?? 0))),
    visibilityMode:
      row.visibility_mode === 'companies'
        ? 'companies'
        : row.visibility_mode === 'public'
          ? 'public'
          : 'all',
    allowedCompanyIds: parseJsonStringArray(row.allowed_company_ids_json),
    status: row.status,
    scheduledStartAt: iso(row.scheduled_start_at),
    actualStartedAt: isoOrNull(row.actual_started_at),
    endedAt: isoOrNull(row.ended_at),
    replayEnabled: Boolean(row.replay_enabled),
    videoSourceType: row.video_source_type,
    videoUrl: row.video_url ?? '',
    videoAssetId: row.video_asset_id ?? null,
    videoOssKey: row.video_oss_key ?? null,
    videoDurationSeconds: Number(row.video_duration_seconds ?? 0),
    onlineMultiplier: Number(row.online_multiplier ?? 1),
    onlineBase: Number(row.online_base ?? 0),
    showOnlineCount: Boolean(row.show_online_count),
    likeMultiplier: Number(row.like_multiplier ?? 1),
    likeBase: Number(row.like_base ?? 0),
    showLikeCount: Boolean(row.show_like_count),
    realLikeCount: Number(row.real_like_count ?? 0),
    peakRealOnline: Number(row.peak_real_online ?? 0),
    totalEnterCount: Number(row.total_enter_count ?? 0),
    globalMute: Boolean(row.global_mute),
    announcement: row.announcement ?? '',
    pinnedMessageId: row.pinned_message_id ?? null,
    danmakuConfig: parseDanmakuConfig(row.danmaku_config_json),
    aiWarmupEnabled: Boolean(row.ai_warmup_enabled ?? 0),
    aiWarmupFrequency:
      row.ai_warmup_frequency === 'low' || row.ai_warmup_frequency === 'high'
        ? row.ai_warmup_frequency
        : 'medium',
    aiWarmupYieldActive: row.ai_warmup_yield_active === undefined ? true : Boolean(row.ai_warmup_yield_active),
    sortOrder: Number(row.sort_order ?? 0),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapOperator(row: OperatorRow): LiveOperator {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    badgeLabel: row.badge_label === '主持人' ? '主持人' : '助教',
    passwordScrypt: row.password_scrypt,
    active: Boolean(row.active),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapMessage(row: MessageRow): LiveMessage {
  return {
    id: row.id,
    roomId: row.room_id,
    msgType: row.msg_type,
    senderUserId: row.sender_user_id ?? null,
    senderUsername: row.sender_username ?? null,
    senderName: row.sender_name,
    senderBadge: row.sender_badge ?? null,
    senderAvatarUrl: row.sender_avatar_url ?? null,
    content: row.content,
    status: row.status,
    moderationSource:
      row.moderation_source === 'keyword' || row.moderation_source === 'ai'
        ? row.moderation_source
        : null,
    moderationReason: row.moderation_reason ?? null,
    matchedWords: parseJsonStringArray(row.matched_words_json),
    createdAt: iso(row.created_at),
  };
}

function mapWarmup(row: WarmupRow): LiveWarmupScript {
  return {
    id: row.id,
    roomId: row.room_id,
    triggerSecond: Number(row.trigger_second ?? 0),
    nickname: row.nickname,
    content: row.content,
    triggeredAt: isoOrNull(row.triggered_at),
    createdAt: iso(row.created_at),
  };
}

function mapWord(row: WordRow): LiveSensitiveWord {
  return {
    id: row.id,
    scope: row.scope === 'room' ? 'room' : 'global',
    roomId: row.room_id ?? null,
    word: row.word,
    createdBy: row.created_by ?? null,
    createdAt: iso(row.created_at),
  };
}

function mapBan(row: BanRow): LiveBan {
  return {
    id: row.id,
    scope: row.scope === 'global' ? 'global' : 'room',
    roomId: row.room_id ?? null,
    viewerUserId: row.viewer_user_id,
    viewerUsername: row.viewer_username ?? '',
    viewerDisplayName: row.viewer_display_name ?? '',
    banType: row.ban_type === 'kick' ? 'kick' : 'mute',
    hideHistory: Boolean(row.hide_history),
    reason: row.reason ?? '',
    createdBy: row.created_by ?? null,
    createdAt: iso(row.created_at),
    liftedAt: isoOrNull(row.lifted_at),
  };
}

function mapWatch(row: WatchRow): LiveWatchRecord {
  return {
    id: row.id,
    roomId: row.room_id,
    viewerUserId: row.viewer_user_id,
    username: row.username,
    displayName: row.display_name,
    companyId: row.company_id ?? null,
    companyName: row.company_name ?? '',
    accountType: row.account_type,
    enterCount: Number(row.enter_count ?? 0),
    totalWatchSeconds: Number(row.total_watch_seconds ?? 0),
    firstEnteredAt: iso(row.first_entered_at),
    lastHeartbeatAt: iso(row.last_heartbeat_at),
  };
}

function mapMedia(row: MediaRow): LiveMediaAsset {
  return {
    id: row.id,
    kind: row.kind === 'video' ? 'video' : 'image',
    storageProvider: row.storage_provider === 'oss' ? 'oss' : 'local',
    ossKey: row.oss_key ?? null,
    storageKey: row.storage_key,
    publicUrl: row.public_url,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes ?? 0),
    durationSeconds: row.duration_seconds == null ? null : Number(row.duration_seconds),
    createdAt: iso(row.created_at),
  };
}

export function createLiveRepository(
  pool: Pool,
  options: { backendDbName?: string } = {},
): LiveRepository {
  const safeBackendDb = options.backendDbName && /^[A-Za-z0-9_]{1,64}$/.test(options.backendDbName)
    ? options.backendDbName
    : undefined;

  return {
    async getSiteSettings() {
      const [rows] = await pool.execute<SiteRow[]>(
        `SELECT site_name, site_subtitle, logo_url, builtin_words_enabled,
                ai_moderation_enabled, ai_moderation_level, ai_moderation_rules, updated_at
           FROM live_site_settings WHERE id = 'default' LIMIT 1`,
      );
      const row = rows[0];
      if (!row) {
        return {
          siteName: '星火企业直播间',
          siteSubtitle: '企业专属高清直播与培训平台',
          logoUrl: null,
          builtinWordsEnabled: true,
          aiModerationEnabled: true,
          aiModerationLevel: 'standard' as LiveAiModerationLevel,
          aiModerationRules: '',
          updatedAt: new Date().toISOString(),
        };
      }
      const level: LiveAiModerationLevel =
        row.ai_moderation_level === 'loose' || row.ai_moderation_level === 'strict'
          ? row.ai_moderation_level
          : 'standard';
      return {
        siteName: row.site_name,
        siteSubtitle: row.site_subtitle,
        logoUrl: row.logo_url ?? null,
        builtinWordsEnabled: Boolean(row.builtin_words_enabled),
        aiModerationEnabled: row.ai_moderation_enabled === undefined ? true : Boolean(row.ai_moderation_enabled),
        aiModerationLevel: level,
        aiModerationRules: row.ai_moderation_rules ?? '',
        updatedAt: iso(row.updated_at),
      };
    },

    async updateSiteSettings(input) {
      const current = await this.getSiteSettings();
      const siteName = input.siteName ?? current.siteName;
      const siteSubtitle = input.siteSubtitle ?? current.siteSubtitle;
      const logoUrl = input.logoUrl !== undefined ? input.logoUrl : current.logoUrl;
      const builtinWordsEnabled = input.builtinWordsEnabled !== undefined ? input.builtinWordsEnabled : current.builtinWordsEnabled;
      const aiModerationEnabled = input.aiModerationEnabled !== undefined ? input.aiModerationEnabled : current.aiModerationEnabled;
      const aiModerationLevel = input.aiModerationLevel ?? current.aiModerationLevel;
      const aiModerationRules = input.aiModerationRules !== undefined ? input.aiModerationRules : current.aiModerationRules;
      await pool.execute(
        `INSERT INTO live_site_settings (
           id, site_name, site_subtitle, logo_url, builtin_words_enabled,
           ai_moderation_enabled, ai_moderation_level, ai_moderation_rules
         )
         VALUES ('default', ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           site_name = VALUES(site_name),
           site_subtitle = VALUES(site_subtitle),
           logo_url = VALUES(logo_url),
           builtin_words_enabled = VALUES(builtin_words_enabled),
           ai_moderation_enabled = VALUES(ai_moderation_enabled),
           ai_moderation_level = VALUES(ai_moderation_level),
           ai_moderation_rules = VALUES(ai_moderation_rules)`,
        [
          siteName,
          siteSubtitle,
          logoUrl,
          builtinWordsEnabled ? 1 : 0,
          aiModerationEnabled ? 1 : 0,
          aiModerationLevel,
          aiModerationRules || null,
        ],
      );
      return this.getSiteSettings();
    },

    async listColumns(includeUnpublished = false) {
      const sql = includeUnpublished
        ? 'SELECT * FROM live_columns ORDER BY sort_order ASC, created_at DESC'
        : `SELECT * FROM live_columns WHERE status = 'published' ORDER BY sort_order ASC, created_at DESC`;
      const [rows] = await pool.execute<ColumnRow[]>(sql);
      return rows.map(mapColumn);
    },

    async findColumnById(id) {
      const [rows] = await pool.execute<ColumnRow[]>('SELECT * FROM live_columns WHERE id = ? LIMIT 1', [id]);
      return rows[0] ? mapColumn(rows[0]) : null;
    },

    async createColumn(input) {
      const id = randomUUID();
      await pool.execute(
        `INSERT INTO live_columns (id, title, description, cover_url, sort_order, status)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [id, input.title, input.description, input.coverUrl, input.sortOrder, input.status],
      );
      const created = await this.findColumnById(id);
      if (!created) throw new LiveError('LIVE_NOT_FOUND', 404, '专栏创建失败');
      return created;
    },

    async updateColumn(id, input) {
      const existing = await this.findColumnById(id);
      if (!existing) return null;
      await pool.execute(
        `UPDATE live_columns
            SET title = ?, description = ?, cover_url = ?, sort_order = ?, status = ?
          WHERE id = ?`,
        [
          input.title ?? existing.title,
          input.description ?? existing.description,
          input.coverUrl !== undefined ? input.coverUrl : existing.coverUrl,
          input.sortOrder ?? existing.sortOrder,
          input.status ?? existing.status,
          id,
        ],
      );
      return this.findColumnById(id);
    },

    async deleteColumn(id) {
      await pool.execute('UPDATE live_rooms SET column_id = NULL WHERE column_id = ?', [id]);
      const [res] = await pool.execute<ResultSetHeader>('DELETE FROM live_columns WHERE id = ?', [id]);
      return res.affectedRows > 0;
    },

    async listRooms(includeDraft = false) {
      const sql = includeDraft
        ? 'SELECT * FROM live_rooms ORDER BY sort_order ASC, scheduled_start_at DESC'
        : `SELECT * FROM live_rooms WHERE status <> 'draft' ORDER BY sort_order ASC, scheduled_start_at DESC`;
      const [rows] = await pool.execute<RoomRow[]>(sql);
      return rows.map(mapRoom);
    },

    async findRoomById(id) {
      const [rows] = await pool.execute<RoomRow[]>('SELECT * FROM live_rooms WHERE id = ? LIMIT 1', [id]);
      return rows[0] ? mapRoom(rows[0]) : null;
    },

    async findRoomByCode(roomCode) {
      const [rows] = await pool.execute<RoomRow[]>('SELECT * FROM live_rooms WHERE room_code = ? LIMIT 1', [roomCode]);
      return rows[0] ? mapRoom(rows[0]) : null;
    },

    async findRoomByStreamName(streamName) {
      const [rows] = await pool.execute<RoomRow[]>('SELECT * FROM live_rooms WHERE stream_name = ? LIMIT 1', [streamName]);
      return rows[0] ? mapRoom(rows[0]) : null;
    },

    async createRoom(input) {
      const id = randomUUID();
      try {
        await pool.execute(
          `INSERT INTO live_rooms (
            id, room_code, column_id, title, speaker_name, description, cover_url,
            layout_mode, stream_mode, stream_app_name, stream_name, push_status,
            custom_flv_url, custom_hls_url, auto_record_replay, push_delay_seconds,
            visibility_mode, allowed_company_ids_json, status,
            scheduled_start_at, replay_enabled, video_source_type, video_url,
            video_asset_id, video_oss_key, video_duration_seconds,
            online_multiplier, online_base, show_online_count,
            like_multiplier, like_base, show_like_count,
            global_mute, announcement, danmaku_config_json,
            ai_warmup_enabled, ai_warmup_frequency, ai_warmup_yield_active, sort_order
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            input.roomCode,
            input.columnId,
            input.title,
            input.speakerName,
            input.description,
            input.coverUrl,
            input.layoutMode,
            input.streamMode ?? 'recorded',
            input.streamAppName ?? 'entlive-stream',
            input.streamName ?? null,
            input.pushStatus ?? 'idle',
            input.customFlvUrl ?? null,
            input.customHlsUrl ?? null,
            (input.autoRecordReplay ?? true) ? 1 : 0,
            Math.max(0, Math.min(300, Math.round(input.pushDelaySeconds ?? 0))),
            input.visibilityMode,
            JSON.stringify(input.allowedCompanyIds),
            input.status,
            toMySqlDate(input.scheduledStartAt),
            input.replayEnabled ? 1 : 0,
            input.videoSourceType,
            input.videoUrl,
            input.videoAssetId,
            input.videoOssKey,
            input.videoDurationSeconds,
            input.onlineMultiplier,
            input.onlineBase,
            input.showOnlineCount ? 1 : 0,
            input.likeMultiplier,
            input.likeBase,
            input.showLikeCount ? 1 : 0,
            input.globalMute ? 1 : 0,
            input.announcement,
            JSON.stringify(input.danmakuConfig ?? DEFAULT_DANMAKU_CONFIG),
            (input.aiWarmupEnabled ?? false) ? 1 : 0,
            input.aiWarmupFrequency ?? 'low',
            (input.aiWarmupYieldActive ?? true) ? 1 : 0,
            input.sortOrder,
          ],
        );
      } catch (error) {
        if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
          throw new LiveError('LIVE_CONFLICT', 409, '该房间号或推流名已被占用，请更换后重试');
        }
        throw error;
      }
      const created = await this.findRoomById(id);
      if (!created) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间创建失败');
      return created;
    },

    async updateRoom(id, input) {
      const existing = await this.findRoomById(id);
      if (!existing) return null;
      try {
        await pool.execute(
          `UPDATE live_rooms SET
            room_code = ?, column_id = ?, title = ?, speaker_name = ?, description = ?, cover_url = ?,
            layout_mode = ?, stream_mode = ?, stream_app_name = ?, stream_name = ?, push_status = ?,
            last_push_at = ?, last_push_done_at = ?, custom_flv_url = ?, custom_hls_url = ?, auto_record_replay = ?, push_delay_seconds = ?,
            visibility_mode = ?, allowed_company_ids_json = ?, status = ?,
            scheduled_start_at = ?, actual_started_at = ?, ended_at = ?, replay_enabled = ?,
            video_source_type = ?, video_url = ?, video_asset_id = ?, video_oss_key = ?, video_duration_seconds = ?,
            online_multiplier = ?, online_base = ?, show_online_count = ?,
            like_multiplier = ?, like_base = ?, show_like_count = ?,
            global_mute = ?, announcement = ?, pinned_message_id = ?, danmaku_config_json = ?,
            ai_warmup_enabled = ?, ai_warmup_frequency = ?, ai_warmup_yield_active = ?, sort_order = ?
          WHERE id = ?`,
          [
            input.roomCode ?? existing.roomCode,
            input.columnId !== undefined ? input.columnId : existing.columnId,
            input.title ?? existing.title,
            input.speakerName ?? existing.speakerName,
            input.description ?? existing.description,
            input.coverUrl !== undefined ? input.coverUrl : existing.coverUrl,
            input.layoutMode ?? existing.layoutMode,
            input.streamMode ?? existing.streamMode,
            input.streamAppName ?? existing.streamAppName,
            input.streamName !== undefined ? input.streamName : existing.streamName,
            input.pushStatus ?? existing.pushStatus,
            input.lastPushAt !== undefined
              ? (input.lastPushAt ? toMySqlDate(input.lastPushAt) : null)
              : (existing.lastPushAt ? new Date(existing.lastPushAt) : null),
            input.lastPushDoneAt !== undefined
              ? (input.lastPushDoneAt ? toMySqlDate(input.lastPushDoneAt) : null)
              : (existing.lastPushDoneAt ? new Date(existing.lastPushDoneAt) : null),
            input.customFlvUrl !== undefined ? input.customFlvUrl : existing.customFlvUrl,
            input.customHlsUrl !== undefined ? input.customHlsUrl : existing.customHlsUrl,
            (input.autoRecordReplay ?? existing.autoRecordReplay) ? 1 : 0,
            Math.max(0, Math.min(300, Math.round(input.pushDelaySeconds ?? existing.pushDelaySeconds))),
            input.visibilityMode ?? existing.visibilityMode,
            JSON.stringify(input.allowedCompanyIds ?? existing.allowedCompanyIds),
            input.status ?? existing.status,
            toMySqlDate(input.scheduledStartAt ?? new Date(existing.scheduledStartAt)),
            input.actualStartedAt !== undefined
              ? (input.actualStartedAt ? toMySqlDate(input.actualStartedAt) : null)
              : (existing.actualStartedAt ? new Date(existing.actualStartedAt) : null),
            input.endedAt !== undefined
              ? (input.endedAt ? toMySqlDate(input.endedAt) : null)
              : (existing.endedAt ? new Date(existing.endedAt) : null),
            (input.replayEnabled ?? existing.replayEnabled) ? 1 : 0,
            input.videoSourceType ?? existing.videoSourceType,
            input.videoUrl ?? existing.videoUrl,
            input.videoAssetId !== undefined ? input.videoAssetId : existing.videoAssetId,
            input.videoOssKey !== undefined ? input.videoOssKey : existing.videoOssKey,
            input.videoDurationSeconds ?? existing.videoDurationSeconds,
            input.onlineMultiplier ?? existing.onlineMultiplier,
            input.onlineBase ?? existing.onlineBase,
            (input.showOnlineCount ?? existing.showOnlineCount) ? 1 : 0,
            input.likeMultiplier ?? existing.likeMultiplier,
            input.likeBase ?? existing.likeBase,
            (input.showLikeCount ?? existing.showLikeCount) ? 1 : 0,
            (input.globalMute ?? existing.globalMute) ? 1 : 0,
            input.announcement !== undefined ? input.announcement : existing.announcement,
            input.pinnedMessageId !== undefined ? input.pinnedMessageId : existing.pinnedMessageId,
            JSON.stringify(input.danmakuConfig ?? existing.danmakuConfig),
            (input.aiWarmupEnabled ?? existing.aiWarmupEnabled) ? 1 : 0,
            input.aiWarmupFrequency ?? existing.aiWarmupFrequency,
            (input.aiWarmupYieldActive ?? existing.aiWarmupYieldActive) ? 1 : 0,
            input.sortOrder ?? existing.sortOrder,
            id,
          ],
        );
      } catch (error) {
        if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
          throw new LiveError('LIVE_CONFLICT', 409, '该房间号或推流名已被占用，请更换后重试');
        }
        throw error;
      }
      return this.findRoomById(id);
    },

    async deleteRoom(id) {
      await pool.execute('DELETE FROM live_messages WHERE room_id = ?', [id]);
      await pool.execute('DELETE FROM live_warmup_scripts WHERE room_id = ?', [id]);
      await pool.execute('DELETE FROM live_sensitive_words WHERE room_id = ?', [id]);
      await pool.execute('DELETE FROM live_bans WHERE room_id = ?', [id]);
      await pool.execute('DELETE FROM live_watch_records WHERE room_id = ?', [id]);
      await pool.execute('DELETE FROM live_stream_events WHERE room_id = ?', [id]);
      await pool.execute('DELETE FROM live_studio_tokens WHERE room_id = ?', [id]);
      const [res] = await pool.execute<ResultSetHeader>('DELETE FROM live_rooms WHERE id = ?', [id]);
      return res.affectedRows > 0;
    },

    async incrementRoomLike(roomId, delta = 1) {
      const safeDelta = Math.max(1, Math.min(50, Math.round(delta)));
      await pool.execute(
        'UPDATE live_rooms SET real_like_count = real_like_count + ? WHERE id = ?',
        [safeDelta, roomId],
      );
      const [rows] = await pool.execute<Array<RowDataPacket & { real_like_count: number }>>(
        'SELECT real_like_count FROM live_rooms WHERE id = ? LIMIT 1',
        [roomId],
      );
      return Number(rows[0]?.real_like_count ?? 0);
    },

    async recordRoomEnterAndPeak(roomId, currentRealOnline) {
      await pool.execute(
        `UPDATE live_rooms
            SET total_enter_count = total_enter_count + 1,
                peak_real_online = GREATEST(peak_real_online, ?)
          WHERE id = ?`,
        [Math.max(0, currentRealOnline), roomId],
      );
    },

    async createViewerSession(input) {
      const id = randomUUID();
      const safeAvatar = normalizeAvatarUrl(input.avatarUrl);
      await pool.execute(
        `INSERT INTO live_viewer_sessions (
          id, token_hash, viewer_user_id, username, display_name, avatar_url,
          company_id, company_name, account_type, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.tokenHash,
          input.viewerUserId,
          input.username,
          input.displayName,
          safeAvatar,
          input.companyId,
          input.companyName,
          input.accountType,
          toMySqlDate(input.expiresAt),
        ],
      );
      return {
        id,
        viewerUserId: input.viewerUserId,
        username: input.username,
        displayName: input.displayName,
        avatarUrl: safeAvatar,
        companyId: input.companyId,
        companyName: input.companyName,
        accountType: input.accountType,
        expiresAt: input.expiresAt.toISOString(),
      };
    },

    async findViewerSession(tokenHash, now) {
      const state = await this.findViewerSessionState(tokenHash, now);
      return state.session;
    },

    async findViewerSessionState(tokenHash, now) {
      const [rows] = await pool.execute<Array<ViewerSessionRow & { revoked_at: Date | string | null; created_at: Date | string }>>(
        `SELECT id, viewer_user_id, username, display_name, avatar_url, company_id, company_name, account_type, expires_at, revoked_at, created_at
           FROM live_viewer_sessions
          WHERE token_hash = ?
          LIMIT 1`,
        [tokenHash],
      );
      const row = rows[0];
      if (!row) return { session: null, kicked: false };
      const expiresMs = new Date(row.expires_at).getTime();
      if (!Number.isFinite(expiresMs) || expiresMs <= now.getTime()) {
        return { session: null, kicked: false };
      }
      if (row.revoked_at) {
        // 若同一账号存在其他仍有效或更新创建的会话，则判定为被新设备顶下线
        const [newer] = await pool.execute<RowDataPacket[]>(
          `SELECT 1
             FROM live_viewer_sessions
            WHERE viewer_user_id = ?
              AND id <> ?
              AND ((revoked_at IS NULL AND expires_at > ?) OR created_at >= ?)
            LIMIT 1`,
          [row.viewer_user_id, row.id, toMySqlDate(now), row.created_at],
        );
        return { session: null, kicked: newer.length > 0 };
      }
      return {
        session: {
          id: row.id,
          viewerUserId: row.viewer_user_id,
          username: row.username,
          displayName: row.display_name,
          avatarUrl: row.avatar_url ?? null,
          companyId: row.company_id ?? null,
          companyName: row.company_name ?? '',
          accountType: row.account_type,
          expiresAt: iso(row.expires_at),
        },
        kicked: false,
      };
    },

    async findWechatViewer(appId, openid) {
      const [rows] = await pool.execute<WechatViewerRow[]>(
        `SELECT id, app_id, openid, unionid, nickname, avatar_url, created_at, updated_at
           FROM live_wechat_viewers
          WHERE app_id = ? AND openid = ?
          LIMIT 1`,
        [appId, openid],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        id: row.id,
        appId: row.app_id,
        openid: row.openid,
        unionid: row.unionid ?? null,
        nickname: row.nickname ?? '',
        avatarUrl: row.avatar_url ?? null,
        createdAt: iso(row.created_at),
        updatedAt: iso(row.updated_at),
      };
    },

    async upsertWechatViewer(input) {
      const existing = await this.findWechatViewer(input.appId, input.openid);
      const safeAvatar = normalizeAvatarUrl(input.avatarUrl);
      const cleanNickname = input.nickname.trim().slice(0, 120);
      if (existing) {
        await pool.execute(
          `UPDATE live_wechat_viewers
              SET unionid = COALESCE(?, unionid),
                  nickname = ?,
                  avatar_url = ?
            WHERE id = ?`,
          [input.unionid ?? null, cleanNickname, safeAvatar, existing.id],
        );
        return (await this.findWechatViewer(input.appId, input.openid)) ?? {
          ...existing,
          unionid: input.unionid ?? existing.unionid,
          nickname: cleanNickname,
          avatarUrl: safeAvatar,
        };
      }
      const id = randomUUID();
      await pool.execute(
        `INSERT INTO live_wechat_viewers (id, app_id, openid, unionid, nickname, avatar_url)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [id, input.appId, input.openid, input.unionid ?? null, cleanNickname, safeAvatar],
      );
      return (await this.findWechatViewer(input.appId, input.openid)) ?? {
        id,
        appId: input.appId,
        openid: input.openid,
        unionid: input.unionid ?? null,
        nickname: cleanNickname,
        avatarUrl: safeAvatar,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    },

    async revokeViewerSession(tokenHash, now) {
      await pool.execute(
        'UPDATE live_viewer_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL',
        [toMySqlDate(now), tokenHash],
      );
    },

    async revokeOtherViewerSessions(viewerUserId, keepSessionId, now) {
      const [res] = await pool.execute<ResultSetHeader>(
        `UPDATE live_viewer_sessions
            SET revoked_at = ?
          WHERE viewer_user_id = ? AND id <> ? AND revoked_at IS NULL`,
        [toMySqlDate(now), viewerUserId, keepSessionId],
      );
      return res.affectedRows;
    },

    async listOperators() {
      const [rows] = await pool.execute<OperatorRow[]>(
        'SELECT * FROM live_operators ORDER BY created_at DESC',
      );
      return rows.map((row) => {
        const mapped = mapOperator(row);
        delete mapped.passwordScrypt;
        return mapped;
      });
    },

    async findOperatorById(id) {
      const [rows] = await pool.execute<OperatorRow[]>(
        'SELECT * FROM live_operators WHERE id = ? LIMIT 1',
        [id],
      );
      return rows[0] ? mapOperator(rows[0]) : null;
    },

    async findOperatorByUsername(username) {
      const [rows] = await pool.execute<OperatorRow[]>(
        'SELECT * FROM live_operators WHERE username = ? LIMIT 1',
        [username],
      );
      return rows[0] ? mapOperator(rows[0]) : null;
    },

    async createOperator(input) {
      const id = randomUUID();
      try {
        await pool.execute(
          `INSERT INTO live_operators (id, username, display_name, badge_label, password_scrypt, active)
           VALUES (?, ?, ?, ?, ?, 1)`,
          [id, input.username, input.displayName, input.badgeLabel, input.passwordScrypt],
        );
      } catch (error) {
        if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
          throw new LiveError('LIVE_CONFLICT', 409, '该场控/助教账号已存在');
        }
        throw error;
      }
      const created = await this.findOperatorById(id);
      if (!created) throw new LiveError('LIVE_NOT_FOUND', 404, '账号创建失败');
      delete created.passwordScrypt;
      return created;
    },

    async updateOperator(id, input) {
      const existing = await this.findOperatorById(id);
      if (!existing) return null;
      await pool.execute(
        `UPDATE live_operators
            SET display_name = ?, badge_label = ?, password_scrypt = ?, active = ?
          WHERE id = ?`,
        [
          input.displayName ?? existing.displayName,
          input.badgeLabel ?? existing.badgeLabel,
          input.passwordScrypt ?? existing.passwordScrypt ?? '',
          (input.active ?? existing.active) ? 1 : 0,
          id,
        ],
      );
      if (input.active === false) {
        await pool.execute(
          'UPDATE live_operator_sessions SET revoked_at = NOW(3) WHERE operator_id = ? AND revoked_at IS NULL',
          [id],
        );
      }
      const updated = await this.findOperatorById(id);
      if (updated) delete updated.passwordScrypt;
      return updated;
    },

    async deleteOperator(id) {
      await pool.execute('DELETE FROM live_operator_sessions WHERE operator_id = ?', [id]);
      const [res] = await pool.execute<ResultSetHeader>('DELETE FROM live_operators WHERE id = ?', [id]);
      return res.affectedRows > 0;
    },

    async createOperatorSession(input) {
      await pool.execute(
        `INSERT INTO live_operator_sessions (id, token_hash, operator_id, expires_at)
         VALUES (?, ?, ?, ?)`,
        [randomUUID(), input.tokenHash, input.operatorId, toMySqlDate(input.expiresAt)],
      );
    },

    async findOperatorSession(tokenHash, now) {
      const [rows] = await pool.execute<OperatorRow[]>(
        `SELECT o.*
           FROM live_operator_sessions s
           JOIN live_operators o ON o.id = s.operator_id
          WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND o.active = 1
          LIMIT 1`,
        [tokenHash, toMySqlDate(now)],
      );
      if (!rows[0]) return null;
      const mapped = mapOperator(rows[0]);
      delete mapped.passwordScrypt;
      return mapped;
    },

    async revokeOperatorSession(tokenHash, now) {
      await pool.execute(
        'UPDATE live_operator_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL',
        [toMySqlDate(now), tokenHash],
      );
    },

    async revokeOtherOperatorSessions(operatorId, keepTokenHash, now) {
      const [res] = await pool.execute<ResultSetHeader>(
        `UPDATE live_operator_sessions
            SET revoked_at = ?
          WHERE operator_id = ? AND token_hash <> ? AND revoked_at IS NULL`,
        [toMySqlDate(now), operatorId, keepTokenHash],
      );
      return res.affectedRows;
    },

    async listMessagesForViewer(roomId, viewerUserId, limit = 120) {
      const safeLimit = Math.max(1, Math.min(300, Math.round(limit)));
      const [rows] = await pool.execute<MessageRow[]>(
        `SELECT * FROM (
           SELECT * FROM live_messages
            WHERE room_id = ?
              AND (status = 'visible' OR (status = 'shadow_hidden' AND sender_user_id = ?))
            ORDER BY created_at DESC
            LIMIT ${safeLimit}
         ) recent ORDER BY created_at ASC`,
        [roomId, viewerUserId],
      );
      return rows.map((row) => ({
        ...mapMessage(row),
        // 观众端永远不泄露「已自见屏蔽」和命中词，对其表现为普通正常消息
        status: 'visible' as const,
        matchedWords: [],
      }));
    },

    async listMessagesForConsole(roomId, limit = 200) {
      const safeLimit = Math.max(1, Math.min(500, Math.round(limit)));
      const [rows] = await pool.execute<MessageRow[]>(
        `SELECT * FROM (
           SELECT * FROM live_messages
            WHERE room_id = ? AND status <> 'deleted'
            ORDER BY created_at DESC
            LIMIT ${safeLimit}
         ) recent ORDER BY created_at ASC`,
        [roomId],
      );
      return rows.map(mapMessage);
    },

    async listViewerMessagesForStats(roomId, limit = 2000) {
      const safeLimit = Math.max(1, Math.min(5000, Math.round(limit)));
      const [rows] = await pool.execute<MessageRow[]>(
        `SELECT * FROM (
           SELECT * FROM live_messages
            WHERE room_id = ? AND msg_type = 'viewer' AND status <> 'deleted'
            ORDER BY created_at DESC
            LIMIT ${safeLimit}
         ) recent ORDER BY created_at ASC`,
        [roomId],
      );
      return rows.map(mapMessage);
    },

    async findMessageById(roomId, messageId) {
      const [rows] = await pool.execute<MessageRow[]>(
        'SELECT * FROM live_messages WHERE room_id = ? AND id = ? LIMIT 1',
        [roomId, messageId],
      );
      return rows[0] ? mapMessage(rows[0]) : null;
    },

    async createMessage(input) {
      const id = randomUUID();
      const rawAvatar = input.senderAvatarUrl?.trim() || null;
      const senderAvatarUrl = rawAvatar && rawAvatar.length <= 512 ? rawAvatar : null;
      const moderationSource = input.moderationSource ?? null;
      const moderationReason = input.moderationReason ?? null;
      await pool.execute(
        `INSERT INTO live_messages (
          id, room_id, msg_type, sender_user_id, sender_username,
          sender_name, sender_badge, sender_avatar_url, content, status,
          moderation_source, moderation_reason, matched_words_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.roomId,
          input.msgType,
          input.senderUserId,
          input.senderUsername,
          input.senderName,
          input.senderBadge,
          senderAvatarUrl,
          input.content,
          input.status,
          moderationSource,
          moderationReason,
          input.matchedWords.length ? JSON.stringify(input.matchedWords) : null,
          toMySqlDate(input.now),
        ],
      );
      return {
        id,
        roomId: input.roomId,
        msgType: input.msgType,
        senderUserId: input.senderUserId,
        senderUsername: input.senderUsername,
        senderName: input.senderName,
        senderBadge: input.senderBadge,
        senderAvatarUrl,
        content: input.content,
        status: input.status,
        moderationSource,
        moderationReason,
        matchedWords: input.matchedWords,
        createdAt: input.now.toISOString(),
      };
    },

    async approveMessage(roomId, messageId) {
      const [res] = await pool.execute<ResultSetHeader>(
        `UPDATE live_messages SET status = 'visible' WHERE room_id = ? AND id = ? AND status = 'shadow_hidden'`,
        [roomId, messageId],
      );
      if (res.affectedRows === 0) return null;
      return this.findMessageById(roomId, messageId);
    },

    async softDeleteMessage(roomId, messageId) {
      const [res] = await pool.execute<ResultSetHeader>(
        `UPDATE live_messages SET status = 'deleted' WHERE room_id = ? AND id = ? AND status <> 'deleted'`,
        [roomId, messageId],
      );
      return res.affectedRows > 0;
    },

    async hideViewerMessagesInRoom(roomId, viewerUserId) {
      const [rows] = await pool.execute<Array<RowDataPacket & { id: string }>>(
        `SELECT id FROM live_messages WHERE room_id = ? AND sender_user_id = ? AND status <> 'deleted'`,
        [roomId, viewerUserId],
      );
      const ids = rows.map((row) => row.id);
      if (ids.length > 0) {
        await pool.execute(
          `UPDATE live_messages SET status = 'deleted' WHERE room_id = ? AND sender_user_id = ? AND status <> 'deleted'`,
          [roomId, viewerUserId],
        );
      }
      return ids;
    },

    async countRoomMessages(roomId) {
      const [rows] = await pool.execute<Array<RowDataPacket & { status: string; cnt: number }>>(
        `SELECT status, COUNT(*) AS cnt FROM live_messages WHERE room_id = ? AND status <> 'deleted' GROUP BY status`,
        [roomId],
      );
      let visible = 0;
      let shadowHidden = 0;
      for (const row of rows) {
        if (row.status === 'visible') visible = Number(row.cnt ?? 0);
        if (row.status === 'shadow_hidden') shadowHidden = Number(row.cnt ?? 0);
      }
      return { visible, shadowHidden };
    },

    async listWarmupScripts(roomId) {
      const [rows] = await pool.execute<WarmupRow[]>(
        'SELECT * FROM live_warmup_scripts WHERE room_id = ? ORDER BY trigger_second ASC, created_at ASC',
        [roomId],
      );
      return rows.map(mapWarmup);
    },

    async createWarmupScript(input) {
      const id = randomUUID();
      await pool.execute(
        `INSERT INTO live_warmup_scripts (id, room_id, trigger_second, nickname, content)
         VALUES (?, ?, ?, ?, ?)`,
        [id, input.roomId, input.triggerSecond, input.nickname, input.content],
      );
      const [rows] = await pool.execute<WarmupRow[]>(
        'SELECT * FROM live_warmup_scripts WHERE id = ? LIMIT 1',
        [id],
      );
      return mapWarmup(rows[0]!);
    },

    async replaceWarmupScripts(roomId, scripts) {
      await pool.execute('DELETE FROM live_warmup_scripts WHERE room_id = ?', [roomId]);
      for (const item of scripts) {
        await pool.execute(
          `INSERT INTO live_warmup_scripts (id, room_id, trigger_second, nickname, content)
           VALUES (?, ?, ?, ?, ?)`,
          [randomUUID(), roomId, item.triggerSecond, item.nickname, item.content],
        );
      }
      return this.listWarmupScripts(roomId);
    },

    async deleteWarmupScript(roomId, scriptId) {
      const [res] = await pool.execute<ResultSetHeader>(
        'DELETE FROM live_warmup_scripts WHERE room_id = ? AND id = ?',
        [roomId, scriptId],
      );
      return res.affectedRows > 0;
    },

    async claimDueWarmupScripts(roomId, elapsedSeconds, now) {
      const [rows] = await pool.execute<WarmupRow[]>(
        `SELECT * FROM live_warmup_scripts
          WHERE room_id = ? AND triggered_at IS NULL AND trigger_second <= ?
          ORDER BY trigger_second ASC, created_at ASC`,
        [roomId, Math.max(0, Math.floor(elapsedSeconds))],
      );
      const claimed: LiveWarmupScript[] = [];
      for (const row of rows) {
        const [res] = await pool.execute<ResultSetHeader>(
          'UPDATE live_warmup_scripts SET triggered_at = ? WHERE id = ? AND triggered_at IS NULL',
          [toMySqlDate(now), row.id],
        );
        if (res.affectedRows > 0) {
          claimed.push({ ...mapWarmup(row), triggeredAt: now.toISOString() });
        }
      }
      return claimed;
    },

    async resetWarmupTriggers(roomId) {
      await pool.execute('UPDATE live_warmup_scripts SET triggered_at = NULL WHERE room_id = ?', [roomId]);
    },

    async listSensitiveWords(scope, roomId) {
      if (scope === 'global') {
        const [rows] = await pool.execute<WordRow[]>(
          `SELECT * FROM live_sensitive_words WHERE scope = 'global' ORDER BY created_at DESC`,
        );
        return rows.map(mapWord);
      }
      if (scope === 'room' && roomId) {
        const [rows] = await pool.execute<WordRow[]>(
          `SELECT * FROM live_sensitive_words WHERE scope = 'room' AND room_id = ? ORDER BY created_at DESC`,
          [roomId],
        );
        return rows.map(mapWord);
      }
      const [rows] = await pool.execute<WordRow[]>(
        'SELECT * FROM live_sensitive_words ORDER BY scope ASC, created_at DESC',
      );
      return rows.map(mapWord);
    },

    async listEffectiveWordsForRoom(roomId) {
      const [rows] = await pool.execute<Array<RowDataPacket & { word: string }>>(
        `SELECT word FROM live_sensitive_words WHERE scope = 'global' OR (scope = 'room' AND room_id = ?)`,
        [roomId],
      );
      return rows.map((row) => row.word);
    },

    async addSensitiveWords(input) {
      const cleaned = [...new Set(input.words.map((w) => w.trim()).filter(Boolean))];
      const created: LiveSensitiveWord[] = [];
      for (const word of cleaned) {
        const id = randomUUID();
        await pool.execute(
          `INSERT INTO live_sensitive_words (id, scope, room_id, word, created_by)
           VALUES (?, ?, ?, ?, ?)`,
          [id, input.scope, input.scope === 'room' ? input.roomId : null, word, input.createdBy],
        );
        created.push({
          id,
          scope: input.scope,
          roomId: input.scope === 'room' ? input.roomId : null,
          word,
          createdBy: input.createdBy,
          createdAt: new Date().toISOString(),
        });
      }
      return created;
    },

    async deleteSensitiveWord(wordId) {
      const [res] = await pool.execute<ResultSetHeader>(
        'DELETE FROM live_sensitive_words WHERE id = ?',
        [wordId],
      );
      return res.affectedRows > 0;
    },

    async listBans(options) {
      const conditions: string[] = [];
      const params: Array<string | number> = [];
      if (options.scope) {
        conditions.push('scope = ?');
        params.push(options.scope);
      }
      if (options.roomId) {
        conditions.push('(scope = \'global\' OR room_id = ?)');
        params.push(options.roomId);
      }
      if (options.activeOnly) {
        conditions.push('lifted_at IS NULL');
      }
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      const [rows] = await pool.execute<BanRow[]>(
        `SELECT * FROM live_bans ${where} ORDER BY created_at DESC`,
        params,
      );
      return rows.map(mapBan);
    },

    async findActiveBanForViewer(viewerUserId, roomId) {
      const [rows] = await pool.execute<BanRow[]>(
        `SELECT * FROM live_bans
          WHERE viewer_user_id = ?
            AND lifted_at IS NULL
            AND (scope = 'global' OR (scope = 'room' AND room_id = ?))
          ORDER BY created_at DESC`,
        [viewerUserId, roomId],
      );
      let kicked: LiveBan | null = null;
      let muted: LiveBan | null = null;
      for (const row of rows) {
        const ban = mapBan(row);
        if (ban.banType === 'kick' && !kicked) kicked = ban;
        if (ban.banType === 'mute' && !muted) muted = ban;
      }
      return { kicked, muted };
    },

    async createBan(input) {
      const id = randomUUID();
      await pool.execute(
        `INSERT INTO live_bans (
          id, scope, room_id, viewer_user_id, viewer_username, viewer_display_name,
          ban_type, hide_history, reason, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.scope,
          input.scope === 'room' ? input.roomId : null,
          input.viewerUserId,
          input.viewerUsername,
          input.viewerDisplayName,
          input.banType,
          input.hideHistory ? 1 : 0,
          input.reason,
          input.createdBy,
          toMySqlDate(input.now),
        ],
      );
      return {
        id,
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
    },

    async liftBan(banId, now) {
      await pool.execute(
        'UPDATE live_bans SET lifted_at = ? WHERE id = ? AND lifted_at IS NULL',
        [toMySqlDate(now), banId],
      );
      return this.findBanById(banId);
    },

    async findBanById(banId) {
      const [rows] = await pool.execute<BanRow[]>('SELECT * FROM live_bans WHERE id = ? LIMIT 1', [banId]);
      return rows[0] ? mapBan(rows[0]) : null;
    },

    async recordViewerEnter(input) {
      const nowDate = toMySqlDate(input.now);
      await pool.execute(
        `INSERT INTO live_watch_records (
          id, room_id, viewer_user_id, username, display_name,
          company_id, company_name, account_type, enter_count, total_watch_seconds,
          first_entered_at, last_heartbeat_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)
        ON DUPLICATE KEY UPDATE
          username = VALUES(username),
          display_name = VALUES(display_name),
          company_id = VALUES(company_id),
          company_name = VALUES(company_name),
          account_type = VALUES(account_type),
          enter_count = enter_count + 1,
          last_heartbeat_at = VALUES(last_heartbeat_at)`,
        [
          randomUUID(),
          input.roomId,
          input.viewer.viewerUserId,
          input.viewer.username,
          input.viewer.displayName,
          input.viewer.companyId,
          input.viewer.companyName,
          input.viewer.accountType,
          nowDate,
          nowDate,
        ],
      );
    },

    async recordViewerHeartbeat(input) {
      const safeDelta = Math.max(0, Math.min(60, Math.round(input.deltaSeconds)));
      const nowDate = toMySqlDate(input.now);
      await pool.execute(
        `INSERT INTO live_watch_records (
          id, room_id, viewer_user_id, username, display_name,
          company_id, company_name, account_type, enter_count, total_watch_seconds,
          first_entered_at, last_heartbeat_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          display_name = VALUES(display_name),
          company_name = VALUES(company_name),
          total_watch_seconds = total_watch_seconds + VALUES(total_watch_seconds),
          last_heartbeat_at = VALUES(last_heartbeat_at)`,
        [
          randomUUID(),
          input.roomId,
          input.viewer.viewerUserId,
          input.viewer.username,
          input.viewer.displayName,
          input.viewer.companyId,
          input.viewer.companyName,
          input.viewer.accountType,
          safeDelta,
          nowDate,
          nowDate,
        ],
      );
    },

    async listWatchRecords(roomId) {
      const [rows] = await pool.execute<WatchRow[]>(
        `SELECT * FROM live_watch_records
          WHERE room_id = ?
          ORDER BY total_watch_seconds DESC, last_heartbeat_at DESC`,
        [roomId],
      );
      return rows.map(mapWatch);
    },

    async createMediaAsset(asset) {
      await pool.execute(
        `INSERT INTO live_media_assets (
          id, kind, storage_provider, oss_key, storage_key, public_url, mime_type, size_bytes, duration_seconds
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          asset.id,
          asset.kind,
          asset.storageProvider,
          asset.ossKey,
          asset.storageKey,
          asset.publicUrl,
          asset.mimeType,
          asset.sizeBytes,
          asset.durationSeconds,
        ],
      );
      return { ...asset, createdAt: new Date().toISOString() };
    },

    async findMediaAssetById(id) {
      const [rows] = await pool.execute<MediaRow[]>(
        'SELECT * FROM live_media_assets WHERE id = ? LIMIT 1',
        [id],
      );
      return rows[0] ? mapMedia(rows[0]) : null;
    },

    async recordStreamEvent(input) {
      const id = randomUUID();
      await pool.execute(
        `INSERT INTO live_stream_events (id, room_id, event_type, source, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [id, input.roomId, input.eventType, input.source, JSON.stringify(input.payload), toMySqlDate(input.now)],
      );
      return {
        id,
        roomId: input.roomId,
        eventType: input.eventType,
        source: input.source,
        payload: input.payload,
        createdAt: input.now.toISOString(),
      };
    },

    async listStreamEvents(roomId, limit = 30) {
      const safeLimit = Math.max(1, Math.min(100, Math.round(limit)));
      const [rows] = await pool.execute<Array<RowDataPacket & {
        id: string;
        room_id: string;
        event_type: LiveStreamEvent['eventType'];
        source: LiveStreamEvent['source'];
        payload_json: string | null;
        created_at: Date;
      }>>(
        `SELECT id, room_id, event_type, source, payload_json, created_at
           FROM live_stream_events
          WHERE room_id = ?
          ORDER BY created_at DESC
          LIMIT ${safeLimit}`,
        [roomId],
      );
      return rows.map((row) => {
        let payload: Record<string, unknown> = {};
        if (row.payload_json) {
          try {
            payload = JSON.parse(row.payload_json) as Record<string, unknown>;
          } catch {
            payload = {};
          }
        }
        return {
          id: row.id,
          roomId: row.room_id,
          eventType: row.event_type,
          source: row.source,
          payload,
          createdAt: iso(row.created_at),
        };
      });
    },

    async createStudioToken(input) {
      const id = randomUUID();
      await pool.execute(
        `INSERT INTO live_studio_tokens (
          id, room_id, token_hash, label, speaker_name, expires_at, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.roomId,
          input.tokenHash,
          input.label,
          input.speakerName,
          toMySqlDate(input.expiresAt),
          input.createdBy,
          toMySqlDate(input.now),
        ],
      );
      return {
        id,
        roomId: input.roomId,
        label: input.label,
        speakerName: input.speakerName,
        expiresAt: input.expiresAt.toISOString(),
        revokedAt: null,
        createdBy: input.createdBy,
        createdAt: input.now.toISOString(),
      };
    },

    async listStudioTokens(roomId) {
      const [rows] = await pool.execute<Array<RowDataPacket & {
        id: string;
        room_id: string;
        label: string;
        speaker_name: string;
        expires_at: Date;
        revoked_at: Date | null;
        created_by: string | null;
        created_at: Date;
      }>>(
        `SELECT id, room_id, label, speaker_name, expires_at, revoked_at, created_by, created_at
           FROM live_studio_tokens
          WHERE room_id = ?
          ORDER BY created_at DESC LIMIT 50`,
        [roomId],
      );
      return rows.map((row) => ({
        id: row.id,
        roomId: row.room_id,
        label: row.label,
        speakerName: row.speaker_name ?? '',
        expiresAt: iso(row.expires_at),
        revokedAt: isoOrNull(row.revoked_at),
        createdBy: row.created_by ?? null,
        createdAt: iso(row.created_at),
      }));
    },

    async findValidStudioToken(tokenHash, roomId, now) {
      const [rows] = await pool.execute<Array<RowDataPacket & {
        id: string;
        room_id: string;
        label: string;
        speaker_name: string;
        expires_at: Date;
        revoked_at: Date | null;
        created_by: string | null;
        created_at: Date;
      }>>(
        `SELECT id, room_id, label, speaker_name, expires_at, revoked_at, created_by, created_at
           FROM live_studio_tokens
          WHERE token_hash = ? AND room_id = ? AND revoked_at IS NULL AND expires_at > ?
          LIMIT 1`,
        [tokenHash, roomId, toMySqlDate(now)],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        id: row.id,
        roomId: row.room_id,
        label: row.label,
        speakerName: row.speaker_name ?? '',
        expiresAt: iso(row.expires_at),
        revokedAt: null,
        createdBy: row.created_by ?? null,
        createdAt: iso(row.created_at),
      };
    },

    async revokeStudioToken(roomId, tokenId, now) {
      const [res] = await pool.execute<ResultSetHeader>(
        'UPDATE live_studio_tokens SET revoked_at = ? WHERE room_id = ? AND id = ? AND revoked_at IS NULL',
        [toMySqlDate(now), roomId, tokenId],
      );
      return res.affectedRows > 0;
    },

    async listKnownCompanies() {
      const map = new Map<string, { companyName: string; aliasName?: string }>();
      if (safeBackendDb) {
        try {
          const [rows] = await pool.execute<Array<RowDataPacket & { id: number | string; company_name: string | null; name: string | null; username: string | null }>>(
            `SELECT id, company_name, name, username FROM \`${safeBackendDb}\`.admin_users
              WHERE gid = 4 AND is_del = 0 AND status = 1
              ORDER BY id DESC LIMIT 2000`,
          );
          for (const row of rows) {
            const id = String(row.id);
            const companyName = (row.company_name ?? row.name ?? row.username ?? `企业 ${id}`).trim();
            const rawAlias = (row.name ?? '').trim();
            const aliasName = rawAlias && rawAlias !== companyName ? rawAlias : undefined;
            map.set(id, { companyName, aliasName });
          }
        } catch {
          // 后台库未授权或不可用时退回本地会话记录
        }
      }
      const [sessionRows] = await pool.execute<Array<RowDataPacket & { company_id: string | null; company_name: string }>>(
        `SELECT DISTINCT company_id, company_name FROM live_viewer_sessions
          WHERE company_id IS NOT NULL AND company_id <> ''`,
      );
      for (const row of sessionRows) {
        if (row.company_id && !map.has(row.company_id)) {
          map.set(row.company_id, { companyName: row.company_name || `企业 ${row.company_id}` });
        }
      }
      return [...map.entries()].map(([companyId, info]) => ({
        companyId,
        companyName: info.companyName,
        ...(info.aliasName ? { aliasName: info.aliasName } : {}),
      }));
    },

    async listCompanyAccounts(companyIds) {
      const normalizedIds = [...new Set((companyIds ?? []).map((id) => id.trim()).filter(Boolean))];
      const numericIds = normalizedIds.filter((id) => /^\d{1,18}$/.test(id));
      const byUsername = new Map<string, LiveCompanyAccountOption>();

      if (safeBackendDb) {
        try {
          if (numericIds.length > 0) {
            const placeholders = numericIds.map(() => '?').join(', ');
            const [rows] = await pool.execute<Array<RowDataPacket & {
              id: number | string;
              username: string | null;
              name: string | null;
              company_name: string | null;
              gid: number | string;
              cardshop_id: number | string | null;
            }>>(
              `SELECT id, username, name, company_name, gid, cardshop_id
                 FROM \`${safeBackendDb}\`.admin_users
                WHERE is_del = 0 AND status = 1
                  AND ((gid = 4 AND id IN (${placeholders}))
                    OR (gid = 5 AND cardshop_id IN (${placeholders}) AND is_yg_status = 1))
                ORDER BY gid ASC, id ASC
                LIMIT 500`,
              [...numericIds, ...numericIds],
            );
            const companyNameMap = new Map<string, string>();
            for (const row of rows) {
              if (Number(row.gid) === 4) {
                companyNameMap.set(String(row.id), (row.company_name ?? row.name ?? row.username ?? '').trim());
              }
            }
            for (const row of rows) {
              const username = (row.username ?? '').trim();
              if (!username) continue;
              const isMain = Number(row.gid) === 4;
              const companyId = isMain ? String(row.id) : String(row.cardshop_id ?? '');
              if (!companyId) continue;
              const displayName = (row.name ?? row.company_name ?? username).trim() || username;
              byUsername.set(username.toLowerCase(), {
                accountId: `backend-${row.id}`,
                username,
                displayName,
                companyId,
                companyName: (row.company_name ?? companyNameMap.get(companyId) ?? '').trim(),
                accountType: isMain ? 'main' : 'sub',
              });
            }
          }
        } catch {
          // 后台库未授权或不可用时退回本地会话记录
        }
      }

      if (normalizedIds.length > 0) {
        const placeholders = normalizedIds.map(() => '?').join(', ');
        const [sessionRows] = await pool.execute<Array<RowDataPacket & {
          viewer_user_id: string;
          username: string;
          display_name: string;
          company_id: string | null;
          company_name: string;
          account_type: LiveAccountType;
        }>>(
          `SELECT viewer_user_id, username, display_name, company_id, company_name, account_type
             FROM live_viewer_sessions
            WHERE company_id IN (${placeholders})
            ORDER BY created_at DESC
            LIMIT 500`,
          normalizedIds,
        );
        for (const row of sessionRows) {
          const key = row.username.trim().toLowerCase();
          if (!key || byUsername.has(key)) continue;
          byUsername.set(key, {
            accountId: row.viewer_user_id,
            username: row.username.trim(),
            displayName: row.display_name.trim() || row.username.trim(),
            companyId: row.company_id ?? '',
            companyName: row.company_name ?? '',
            accountType: row.account_type,
          });
        }
      }

      return [...byUsername.values()].sort((a, b) => {
        if (a.accountType !== b.accountType) return a.accountType === 'main' ? -1 : 1;
        return a.displayName.localeCompare(b.displayName, 'zh-CN');
      });
    },
  };
}
