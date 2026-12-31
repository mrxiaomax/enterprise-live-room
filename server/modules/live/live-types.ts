import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export type LiveRoomStatus = 'draft' | 'scheduled' | 'live' | 'ended';
export type LiveEffectiveStatus = 'draft' | 'preview' | 'live' | 'ended' | 'replay';
export type LiveLayoutMode = 'landscape' | 'portrait';
export type LiveStreamMode = 'recorded' | 'rtmp';
export type LivePushStatus = 'idle' | 'pushing' | 'interrupted' | 'ended';
export type LiveVisibilityMode = 'all' | 'companies' | 'public';
export type LiveVideoSourceType = 'oss' | 'local' | 'url';
export type LiveAccountType = 'main' | 'sub' | 'trial' | 'demo' | 'wechat';
export type LiveMessageType = 'viewer' | 'host' | 'assistant' | 'warmup' | 'system';
export type LiveMessageStatus = 'visible' | 'shadow_hidden' | 'deleted';
export type LiveModerationSource = 'keyword' | 'ai';
export type LiveAiModerationLevel = 'loose' | 'standard' | 'strict';
export type LiveAiWarmupFrequency = 'low' | 'medium' | 'high';
export type LiveBanType = 'mute' | 'kick';
export type LiveScope = 'room' | 'global';

export interface DanmakuConfig {
  enabled: boolean;
  area: 'top' | 'half' | 'full';
  speed: 'slow' | 'normal' | 'fast';
  fontSize: number;
  opacity: number;
}

export const DEFAULT_DANMAKU_CONFIG: DanmakuConfig = {
  enabled: true,
  area: 'half',
  speed: 'normal',
  fontSize: 18,
  opacity: 0.88,
};

export function parseDanmakuConfig(raw: string | DanmakuConfig | null | undefined): DanmakuConfig {
  if (!raw) return { ...DEFAULT_DANMAKU_CONFIG };
  let parsed: Partial<DanmakuConfig> = {};
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw) as Partial<DanmakuConfig>;
    } catch {
      return { ...DEFAULT_DANMAKU_CONFIG };
    }
  } else {
    parsed = raw;
  }
  const area = parsed.area === 'top' || parsed.area === 'half' || parsed.area === 'full'
    ? parsed.area
    : DEFAULT_DANMAKU_CONFIG.area;
  const speed = parsed.speed === 'slow' || parsed.speed === 'normal' || parsed.speed === 'fast'
    ? parsed.speed
    : DEFAULT_DANMAKU_CONFIG.speed;
  const fontSize = typeof parsed.fontSize === 'number' && Number.isFinite(parsed.fontSize)
    ? Math.min(32, Math.max(12, Math.round(parsed.fontSize)))
    : DEFAULT_DANMAKU_CONFIG.fontSize;
  const opacity = typeof parsed.opacity === 'number' && Number.isFinite(parsed.opacity)
    ? Math.min(1, Math.max(0.2, Math.round(parsed.opacity * 100) / 100))
    : DEFAULT_DANMAKU_CONFIG.opacity;
  return {
    enabled: parsed.enabled !== false,
    area,
    speed,
    fontSize,
    opacity,
  };
}

export interface LiveSiteSettings {
  siteName: string;
  siteSubtitle: string;
  logoUrl: string | null;
  builtinWordsEnabled: boolean;
  aiModerationEnabled: boolean;
  aiModerationLevel: LiveAiModerationLevel;
  aiModerationRules: string;
  updatedAt: string;
}

export interface LiveColumn {
  id: string;
  title: string;
  description: string;
  coverUrl: string | null;
  sortOrder: number;
  status: 'draft' | 'published' | 'archived';
  createdAt: string;
  updatedAt: string;
}

export interface LiveRoom {
  id: string;
  roomCode: string;
  columnId: string | null;
  title: string;
  speakerName: string;
  description: string;
  coverUrl: string | null;
  layoutMode: LiveLayoutMode;
  streamMode: LiveStreamMode;
  streamAppName: string;
  streamName: string | null;
  pushStatus: LivePushStatus;
  lastPushAt: string | null;
  lastPushDoneAt: string | null;
  customFlvUrl: string | null;
  customHlsUrl: string | null;
  autoRecordReplay: boolean;
  pushDelaySeconds: number;
  visibilityMode: LiveVisibilityMode;
  allowedCompanyIds: string[];
  status: LiveRoomStatus;
  scheduledStartAt: string;
  actualStartedAt: string | null;
  endedAt: string | null;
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
  realLikeCount: number;
  peakRealOnline: number;
  totalEnterCount: number;
  globalMute: boolean;
  announcement: string;
  pinnedMessageId: string | null;
  danmakuConfig: DanmakuConfig;
  aiWarmupEnabled: boolean;
  aiWarmupFrequency: LiveAiWarmupFrequency;
  aiWarmupYieldActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface LiveRoomPlaybackState {
  effectiveStatus: LiveEffectiveStatus;
  playbackOffsetSeconds: number;
  countdownSeconds: number;
  baseStartAt: string;
}

export interface LiveViewerSession {
  id: string;
  viewerUserId: string;
  username: string;
  displayName: string;
  avatarUrl?: string | null;
  companyId: string | null;
  companyName: string;
  accountType: LiveAccountType;
  expiresAt: string;
}

export interface LiveWechatViewer {
  id: string;
  appId: string;
  openid: string;
  unionid: string | null;
  nickname: string;
  avatarUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LiveOperator {
  id: string;
  username: string;
  displayName: string;
  badgeLabel: '主持人' | '助教';
  passwordScrypt?: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LiveAdminActor {
  role: 'super' | 'operator';
  id: string;
  username: string;
  displayName: string;
  badgeLabel: '主持人' | '助教';
}

export interface LiveMessage {
  id: string;
  roomId: string;
  msgType: LiveMessageType;
  senderUserId: string | null;
  senderUsername: string | null;
  senderName: string;
  senderBadge: string | null;
  senderAvatarUrl: string | null;
  content: string;
  status: LiveMessageStatus;
  moderationSource: LiveModerationSource | null;
  moderationReason: string | null;
  matchedWords: string[];
  createdAt: string;
}

export interface LiveWarmupScript {
  id: string;
  roomId: string;
  triggerSecond: number;
  nickname: string;
  content: string;
  triggeredAt: string | null;
  createdAt: string;
}

export interface LiveSensitiveWord {
  id: string;
  scope: LiveScope;
  roomId: string | null;
  word: string;
  createdBy: string | null;
  createdAt: string;
}

export interface LiveBan {
  id: string;
  scope: LiveScope;
  roomId: string | null;
  viewerUserId: string;
  viewerUsername: string;
  viewerDisplayName: string;
  banType: LiveBanType;
  hideHistory: boolean;
  reason: string;
  createdBy: string | null;
  createdAt: string;
  liftedAt: string | null;
}

export interface LiveWatchRecord {
  id: string;
  roomId: string;
  viewerUserId: string;
  username: string;
  displayName: string;
  companyId: string | null;
  companyName: string;
  accountType: LiveAccountType;
  enterCount: number;
  totalWatchSeconds: number;
  firstEnteredAt: string;
  lastHeartbeatAt: string;
}

export interface LiveMediaAsset {
  id: string;
  kind: 'video' | 'image';
  storageProvider: 'local' | 'oss';
  ossKey: string | null;
  storageKey: string;
  publicUrl: string;
  mimeType: string;
  sizeBytes: number;
  durationSeconds: number | null;
  createdAt: string;
}

export interface LiveStreamEvent {
  id: string;
  roomId: string;
  eventType: 'publish' | 'publish_done' | 'record_ready' | 'manual_interrupt';
  source: 'aliyun_webhook' | 'local_sim' | 'admin';
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface LiveStudioToken {
  id: string;
  roomId: string;
  label: string;
  speakerName: string;
  expiresAt: string;
  revokedAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface LiveCompanyOption {
  companyId: string;
  companyName: string;
  aliasName?: string;
}

export interface LiveCompanyAccountOption {
  accountId: string;
  username: string;
  displayName: string;
  companyId: string;
  companyName: string;
  accountType: LiveAccountType;
}

export class LiveError extends Error {
  constructor(
    readonly code:
      | 'LIVE_UNAUTHORIZED'
      | 'LIVE_FORBIDDEN'
      | 'LIVE_NOT_FOUND'
      | 'LIVE_CONFLICT'
      | 'LIVE_INVALID_REQUEST'
      | 'LIVE_BANNED'
      | 'LIVE_MUTED'
      | 'LIVE_GLOBAL_MUTED'
      | 'LIVE_OSS_NOT_ENABLED'
      | 'LIVE_OSS_UNAVAILABLE'
      | 'LIVE_MEDIA_INVALID'
      | 'LIVE_MEDIA_TOO_LARGE',
    readonly statusCode: 400 | 401 | 403 | 404 | 409 | 413 | 502,
    message: string,
  ) {
    super(message);
    this.name = 'LiveError';
  }
}

/**
 * 计算场次当前有效播放态（服务端时钟驱动）：
 * - draft：草稿，未发布；
 * - ended：已结束；若开启回放则对外表现为 replay；
 * - scheduled 且未到开播时间：preview（预告倒计时）；
 * - live 或 scheduled 已到开播时间：
 *     若配置了有效时长且已播完 -> 自动视为 ended（或 replay）；
 *     否则 -> live + 精确 playbackOffsetSeconds。
 */
export function computeRoomPlaybackState(room: Pick<
  LiveRoom,
  'status' | 'scheduledStartAt' | 'actualStartedAt' | 'replayEnabled' | 'videoDurationSeconds'
> & { streamMode?: LiveStreamMode }, now: Date): LiveRoomPlaybackState {
  const nowMs = now.getTime();
  const scheduledMs = Date.parse(room.scheduledStartAt);
  const actualMs = room.actualStartedAt ? Date.parse(room.actualStartedAt) : NaN;
  const baseMs = Number.isFinite(actualMs) ? actualMs : scheduledMs;
  const baseStartAt = new Date(Number.isFinite(baseMs) ? baseMs : nowMs).toISOString();

  if (room.status === 'draft') {
    return { effectiveStatus: 'draft', playbackOffsetSeconds: 0, countdownSeconds: 0, baseStartAt };
  }

  if (room.status === 'ended') {
    return {
      effectiveStatus: room.replayEnabled ? 'replay' : 'ended',
      playbackOffsetSeconds: 0,
      countdownSeconds: 0,
      baseStartAt,
    };
  }

  // 真人实时推流模式：由 OBS 推流回调或控场台手动置 live 驱动，不按录播时长自动结束，也不计算视频偏移
  if (room.streamMode === 'rtmp') {
    if (room.status === 'live') {
      return {
        effectiveStatus: 'live',
        playbackOffsetSeconds: 0,
        countdownSeconds: 0,
        baseStartAt,
      };
    }
    return {
      effectiveStatus: 'preview',
      playbackOffsetSeconds: 0,
      countdownSeconds: Number.isFinite(scheduledMs) ? Math.max(0, Math.ceil((scheduledMs - nowMs) / 1000)) : 0,
      baseStartAt,
    };
  }

  if (room.status === 'scheduled' && Number.isFinite(scheduledMs) && nowMs < scheduledMs) {
    return {
      effectiveStatus: 'preview',
      playbackOffsetSeconds: 0,
      countdownSeconds: Math.max(0, Math.ceil((scheduledMs - nowMs) / 1000)),
      baseStartAt,
    };
  }

  const elapsed = Number.isFinite(baseMs) ? Math.max(0, Math.floor((nowMs - baseMs) / 1000)) : 0;
  if (room.videoDurationSeconds > 0 && elapsed >= room.videoDurationSeconds) {
    return {
      effectiveStatus: room.replayEnabled ? 'replay' : 'ended',
      playbackOffsetSeconds: room.videoDurationSeconds,
      countdownSeconds: 0,
      baseStartAt,
    };
  }

  return {
    effectiveStatus: 'live',
    playbackOffsetSeconds: elapsed,
    countdownSeconds: 0,
    baseStartAt,
  };
}

/** 展示人数 / 点赞数 = 真实值 × 倍数 + 基数（隐藏时返回 null） */
export function computeDisplayCount(
  realCount: number,
  multiplier: number,
  base: number,
  visible: boolean,
): number | null {
  if (!visible) return null;
  const safeReal = Math.max(0, Number.isFinite(realCount) ? realCount : 0);
  const safeMul = Number.isFinite(multiplier) && multiplier >= 0 ? multiplier : 1;
  const safeBase = Number.isFinite(base) ? base : 0;
  return Math.max(0, Math.round(safeReal * safeMul + safeBase));
}

/**
 * 判断观众会话是否有权观看该场次：
 * - 微信小程序/服务号外部观众（accountType === 'wechat'）：仅可观看 visibilityMode === 'public' 的场次；
 * - 本公司系统账号（companyId 属于 ownCompanyIds）：默认拥有所有已发布直播间的观看权限；
 * - 其他企业系统账号：public 与 all 均可见，companies 按 companyId / companyName 白名单可见。
 */
export function canViewerAccessRoom(
  room: Pick<LiveRoom, 'visibilityMode' | 'allowedCompanyIds'>,
  viewer: Pick<LiveViewerSession, 'companyId' | 'companyName'> & { accountType?: LiveAccountType },
  ownCompanyIds?: readonly string[],
): boolean {
  if (viewer.accountType === 'wechat') {
    return room.visibilityMode === 'public';
  }
  if (ownCompanyIds && ownCompanyIds.length > 0 && viewer.companyId) {
    const ownSet = new Set(ownCompanyIds.map((item) => item.trim()).filter(Boolean));
    if (ownSet.has(viewer.companyId.trim())) {
      return true;
    }
  }
  if (room.visibilityMode !== 'companies') return true;
  if (!room.allowedCompanyIds.length) return false;
  const allowed = new Set(room.allowedCompanyIds.map((item) => item.trim()).filter(Boolean));
  if (viewer.companyId && allowed.has(viewer.companyId.trim())) return true;
  if (viewer.companyName && allowed.has(viewer.companyName.trim())) return true;
  return false;
}

const KEY_LENGTH = 64;

function deriveScrypt(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LENGTH, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashLivePassword(password: string): Promise<string> {
  if (password.length < 6 || password.length > 256) {
    throw new LiveError('LIVE_INVALID_REQUEST', 400, '密码长度需为 6-256 位');
  }
  const salt = randomBytes(16);
  const key = await deriveScrypt(password, salt);
  return `scrypt$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyLivePassword(password: string, encoded: string): Promise<boolean> {
  const [algorithm, saltValue, keyValue, extra] = encoded.split('$');
  if (algorithm !== 'scrypt' || !saltValue || !keyValue || extra) return false;
  try {
    const salt = Buffer.from(saltValue, 'base64url');
    const expected = Buffer.from(keyValue, 'base64url');
    if (salt.length !== 16 || expected.length !== KEY_LENGTH) return false;
    const actual = await deriveScrypt(password, salt);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
