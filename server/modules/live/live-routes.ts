import { randomInt, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { MultipartFile } from '@fastify/multipart';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { createOpaqueToken, hashToken } from '../../security/tokens.js';
import { COOKIE_NAME, requireAdmin } from '../admin/admin-guard.js';
import type { AdminServicePort } from '../admin/admin-routes.js';
import type { WechatClient } from '../auth/wechat-client.js';
import type { OfficialAccountClient } from '../oauth/official-account-client.js';
import { OssError, type OssProvider } from '../media/oss-client.js';
import {
  authenticateLiveViewer,
  clearLiveCookie,
  isSuperViewerSession,
  LIVE_OPERATOR_COOKIE,
  LIVE_SESSION_KICKED_CODE,
  LIVE_SESSION_KICKED_MESSAGE,
  LIVE_VIEWER_COOKIE,
  requireLiveConsoleActor,
  requireLiveSuperActor,
  requireLiveViewer,
  resolveLiveAdminActor,
  setLiveCookie,
  type LiveSuperAccountConfig,
  type ViewerCredentialVerifier,
} from './live-auth.js';
import {
  BUILTIN_SENSITIVE_WORDS,
  matchSensitiveWords,
  pickRandomWarmupNickname,
  WARMUP_NICKNAME_POOL,
} from './live-content-filter.js';
import { LiveRoomHub, type LiveBroadcasterLock } from './live-hub.js';
import { createLiveAiService, type LiveAiService } from './live-ai-service.js';
import { LiveAsrManager } from './live-asr-manager.js';
import type { LiveRepository } from './live-repository.js';
import { LiveRtmpBridge } from './live-rtmp-bridge.js';
import {
  buildRoomStreamUrls,
  generateStreamName,
  readLiveStreamConfig,
  verifyAliyunWebhookSignature,
  type LiveStreamProviderConfig,
} from './live-stream-provider.js';
import {
  canViewerAccessRoom,
  computeDisplayCount,
  computeRoomPlaybackState,
  DEFAULT_DANMAKU_CONFIG,
  hashLivePassword,
  LiveError,
  parseDanmakuConfig,
  verifyLivePassword,
  type LiveMessage,
  type LiveRoom,
  type LiveViewerSession,
} from './live-types.js';

export interface LiveRouteDependencies {
  adminService: AdminServicePort;
  repository: LiveRepository;
  verifyViewerCredentials: ViewerCredentialVerifier;
  ossProvider?: OssProvider;
  uploadDirectory?: string;
  customerWebOrigins?: string[];
  secureCookies?: boolean;
  allowDevAuth?: boolean;
  superAccountConfig?: LiveSuperAccountConfig;
  streamConfig?: LiveStreamProviderConfig;
  now?: () => Date;
  hub?: LiveRoomHub;
  rtmpBridge?: LiveRtmpBridge;
  warmupTickMs?: number;
  dashscopeApiKey?: string;
  aiService?: LiveAiService;
  asrManager?: LiveAsrManager;
  wechatClient?: WechatClient;
  wechatAppId?: string;
  officialAccountClient?: OfficialAccountClient | null;
  publicOrigin?: string;
  liveWebOrigin?: string;
}

const VIEWER_SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const OPERATOR_SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const WECHAT_PROFILE_TOKEN_MS = 10 * 60 * 1000;
const WECHAT_EXCHANGE_TICKET_MS = 60 * 1000;
const WECHAT_OA_STATE_MS = 5 * 60 * 1000;
const MAX_WECHAT_AVATAR_BYTES = 2 * 1024 * 1024;
const MAX_LOCAL_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_LOCAL_VIDEO_BYTES = 500 * 1024 * 1024;
const MAX_OSS_LIVE_VIDEO_BYTES = 2 * 1024 * 1024 * 1024;

const danmakuSchema = z.object({
  enabled: z.boolean().default(true),
  area: z.enum(['top', 'half', 'full']).default('half'),
  speed: z.enum(['slow', 'normal', 'fast']).default('normal'),
  fontSize: z.number().int().min(12).max(32).default(18),
  opacity: z.number().min(0.2).max(1).default(0.88),
});

const viewerLoginBody = z.object({
  username: z.string().trim().min(1).max(120),
  password: z.string().min(1).max(256),
}).strict();

const wechatLoginBody = z.object({
  code: z.string().trim().min(1, '缺少微信登录凭证 code').max(128),
  room_code: z.string().trim().max(32).optional(),
  force_profile: z.boolean().optional(),
}).strict();

const wechatProfileBody = z.object({
  profile_token: z.string().trim().min(16).max(160),
  nickname: z.string().trim().min(1, '请填写微信昵称').max(32, '昵称最多 32 个字符'),
  avatar_url: z.string().trim().min(1, '请选择微信头像').max(512),
}).strict();

const wechatExchangeBody = z.object({
  ticket: z.string().trim().min(16).max(160),
}).strict();

const operatorLoginBody = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
}).strict();

const siteUpdateBody = z.object({
  site_name: z.string().trim().min(1).max(120).optional(),
  site_subtitle: z.string().trim().max(255).optional(),
  logo_url: z.string().trim().max(512).nullable().optional(),
  builtin_words_enabled: z.boolean().optional(),
  ai_moderation_enabled: z.boolean().optional(),
  ai_moderation_level: z.enum(['loose', 'standard', 'strict']).optional(),
  ai_moderation_rules: z.string().trim().max(1000).optional(),
}).strict();

const aiWarmupControlBody = z.object({
  ai_warmup_enabled: z.boolean().optional(),
  ai_warmup_frequency: z.enum(['low', 'medium', 'high']).optional(),
  ai_warmup_yield_active: z.boolean().optional(),
}).strict();

const aiGenerateScriptsBody = z.object({
  room_id: z.string().trim().max(64).optional(),
  title: z.string().trim().min(1, '请先填写直播主题').max(200),
  speaker_name: z.string().trim().max(120).default(''),
  description: z.string().trim().max(4000).default(''),
  video_url: z.string().trim().max(1024).default(''),
  video_asset_id: z.string().trim().max(64).nullable().optional(),
  video_oss_key: z.string().trim().max(512).nullable().optional(),
  video_duration_seconds: z.number().int().min(0).max(86400).default(0),
  target_count: z.number().int().min(3).max(30).optional(),
}).strict();

const columnCreateBody = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).default(''),
  cover_url: z.string().trim().max(512).nullable().optional(),
  sort_order: z.number().int().min(-9999).max(9999).default(0),
  status: z.enum(['draft', 'published', 'archived']).default('published'),
}).strict();

const columnUpdateBody = columnCreateBody.partial().strict();

const roomCodePattern = /^[A-Za-z0-9_-]{3,32}$/;

const roomCreateBody = z.object({
  room_code: z.string().trim().regex(roomCodePattern, '房间号仅支持 3-32 位字母、数字、下划线或短横线').optional(),
  column_id: z.string().trim().min(1).max(64).nullable().optional(),
  title: z.string().trim().min(1).max(200),
  speaker_name: z.string().trim().max(120).default(''),
  description: z.string().trim().max(4000).default(''),
  cover_url: z.string().trim().max(512).nullable().optional(),
  layout_mode: z.enum(['landscape', 'portrait']).default('landscape'),
  stream_mode: z.enum(['recorded', 'rtmp']).default('recorded'),
  stream_app_name: z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, '应用名仅支持字母、数字、下划线或短横线').default('entlive-stream'),
  stream_name: z.string().trim().regex(/^[A-Za-z0-9_-]{3,128}$/, '推流名仅支持 3-128 位字母、数字、下划线或短横线').nullable().optional(),
  custom_flv_url: z.string().trim().max(1024).nullable().optional(),
  custom_hls_url: z.string().trim().max(1024).nullable().optional(),
  auto_record_replay: z.boolean().default(true),
  push_delay_seconds: z.number().int().min(0).max(300).default(0),
  visibility_mode: z.enum(['all', 'companies', 'public']).default('all'),
  allowed_company_ids: z.array(z.string().trim().min(1).max(120)).max(200).default([]),
  status: z.enum(['draft', 'scheduled', 'live', 'ended']).default('scheduled'),
  scheduled_start_at: z.string().min(1),
  replay_enabled: z.boolean().default(false),
  video_source_type: z.enum(['oss', 'local', 'url']).default('url'),
  video_url: z.string().trim().max(1024).default(''),
  video_asset_id: z.string().trim().max(64).nullable().optional(),
  video_oss_key: z.string().trim().max(512).nullable().optional(),
  video_duration_seconds: z.number().int().min(0).max(86400).default(0),
  online_multiplier: z.number().min(0).max(1000).default(1),
  online_base: z.number().int().min(0).max(1000000).default(50),
  show_online_count: z.boolean().default(true),
  like_multiplier: z.number().min(0).max(1000).default(1),
  like_base: z.number().int().min(0).max(10000000).default(30),
  show_like_count: z.boolean().default(true),
  global_mute: z.boolean().default(false),
  announcement: z.string().trim().max(1000).default(''),
  danmaku_config: danmakuSchema.optional(),
  ai_warmup_enabled: z.boolean().default(false),
  ai_warmup_frequency: z.enum(['low', 'medium', 'high']).default('low'),
  ai_warmup_yield_active: z.boolean().default(true),
  sort_order: z.number().int().min(-9999).max(9999).default(0),
}).strict();

const roomUpdateBody = roomCreateBody.partial().strict();

const roomStatusBody = z.object({
  action: z.enum(['start_live', 'end_live', 'toggle_replay', 'reset_scheduled']),
  replay_enabled: z.boolean().optional(),
}).strict();

const roomControlBody = z.object({
  announcement: z.string().trim().max(1000).optional(),
  global_mute: z.boolean().optional(),
  online_multiplier: z.number().min(0).max(1000).optional(),
  online_base: z.number().int().min(0).max(1000000).optional(),
  show_online_count: z.boolean().optional(),
  like_multiplier: z.number().min(0).max(1000).optional(),
  like_base: z.number().int().min(0).max(10000000).optional(),
  show_like_count: z.boolean().optional(),
  danmaku_config: danmakuSchema.optional(),
}).strict();

const viewerMessageBody = z.object({
  content: z.string().trim().min(1, '请输入发言内容').max(500, '单条消息最多 500 字'),
}).strict();

const consoleMessageBody = z.object({
  mode: z.enum(['staff', 'warmup']).default('staff'),
  content: z.string().trim().min(1, '请输入消息内容').max(500),
  nickname: z.string().trim().max(120).optional(),
  badge_label: z.enum(['主持人', '助教']).optional(),
  sender_avatar_url: z.string().trim().max(512).nullable().optional(),
}).strict();

const pinBody = z.object({
  message_id: z.string().trim().min(1).max(64).nullable(),
}).strict();

const likeBody = z.object({
  count: z.number().int().min(1).max(20).default(1),
}).strict();

const heartbeatBody = z.object({
  delta_seconds: z.number().int().min(1).max(60).default(15),
}).strict();

const warmupItemSchema = z.object({
  trigger_second: z.number().int().min(0).max(86400),
  nickname: z.string().trim().max(120).optional(),
  content: z.string().trim().min(1).max(500),
}).strict();

const warmupReplaceBody = z.object({
  scripts: z.array(warmupItemSchema).max(500),
}).strict();

const wordsAddBody = z.object({
  scope: z.enum(['global', 'room']).default('global'),
  room_id: z.string().trim().min(1).max(64).nullable().optional(),
  words: z.array(z.string().trim().min(1).max(120)).min(1).max(200),
}).strict();

const banCreateBody = z.object({
  scope: z.enum(['room', 'global']).default('room'),
  room_id: z.string().trim().min(1).max(64).nullable().optional(),
  viewer_user_id: z.string().trim().min(1).max(64),
  viewer_username: z.string().trim().max(120).default(''),
  viewer_display_name: z.string().trim().max(120).default(''),
  ban_type: z.enum(['mute', 'kick']),
  hide_history: z.boolean().default(true),
  reason: z.string().trim().max(255).default(''),
}).strict();

const operatorCreateBody = z.object({
  username: z.string().trim().min(1, '请选择或填写企业内账号').max(64, '账号长度不能超过 64 个字符'),
  display_name: z.string().trim().min(1).max(120),
  badge_label: z.enum(['主持人', '助教']).default('助教'),
  password: z.string().min(6, '密码至少 6 位').max(256).optional(),
}).strict();

const operatorUpdateBody = z.object({
  display_name: z.string().trim().min(1).max(120).optional(),
  badge_label: z.enum(['主持人', '助教']).optional(),
  password: z.string().min(6, '密码至少 6 位').max(256).optional(),
  active: z.boolean().optional(),
}).strict();

const ossTicketBody = z.object({
  filename: z.string().trim().min(1).max(200),
  size_bytes: z.number().int().positive().optional(),
}).strict();

const ossCompleteBody = z.object({
  media_id: z.string().uuid(),
  duration_seconds: z.number().int().min(0).max(86400).optional(),
}).strict();

const streamSimulateBody = z.object({
  action: z.enum(['publish', 'interrupt', 'resume', 'end_with_record']),
  record_video_url: z.string().trim().max(1024).optional(),
  record_duration_seconds: z.number().int().min(0).max(86400).optional(),
}).strict();

const studioTokenCreateBody = z.object({
  label: z.string().trim().min(1).max(120).default('特邀讲师'),
  speaker_name: z.string().trim().max(120).default(''),
  ttl_hours: z.number().min(0.5).max(168).default(12),
}).strict();

const studioStateBody = z.object({
  action: z.enum(['start', 'interrupt', 'resume', 'end']),
  transport: z.enum(['aliyun_rtmp_bridge', 'aliyun_rts', 'local_webrtc']).default('local_webrtc'),
  push_delay_seconds: z.number().int().min(0).max(300).optional(),
  record_enabled: z.boolean().optional(),
  studio_session_id: z.string().trim().min(1).max(120).optional(),
  force_takeover: z.boolean().optional(),
}).strict();

const studioDelayBody = z.object({
  push_delay_seconds: z.number().int().min(0).max(300),
}).strict();

const studioMessageBody = z.object({
  content: z.string().trim().min(1, '请输入发言内容').max(500),
}).strict();

const webrtcJoinBody = z.object({
  viewer_client_id: z.string().trim().min(1).max(120),
}).strict();

const webrtcSignalBody = z.object({
  viewer_client_id: z.string().trim().min(1).max(120),
  signal_type: z.enum(['offer', 'answer', 'ice']),
  payload: z.unknown(),
}).strict();

function parseBody<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw ?? {});
  if (!result.success) {
    const firstIssue = result.error.issues[0]?.message ?? '请求参数不正确';
    throw new LiveError('LIVE_INVALID_REQUEST', 400, firstIssue);
  }
  return result.data;
}

function parseIsoDate(raw: string): Date {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new LiveError('LIVE_INVALID_REQUEST', 400, '开播时间格式不正确');
  }
  return parsed;
}

function generateRoomCode(): string {
  return String(randomInt(100000, 999999));
}

function serializeViewer(session: LiveViewerSession) {
  return {
    viewer_user_id: session.viewerUserId,
    username: session.username,
    display_name: session.displayName,
    avatar_url: session.avatarUrl ?? null,
    company_id: session.companyId,
    company_name: session.companyName,
    account_type: session.accountType,
    expires_at: session.expiresAt,
  };
}

function serializePublicMessage(msg: LiveMessage) {
  return {
    id: msg.id,
    room_id: msg.roomId,
    msg_type: msg.msgType,
    sender_user_id: msg.senderUserId,
    sender_name: msg.senderName,
    sender_badge: msg.senderBadge,
    sender_avatar_url: msg.senderAvatarUrl ?? null,
    content: msg.content,
    created_at: msg.createdAt,
  };
}

function serializeConsoleMessage(msg: LiveMessage) {
  return {
    ...serializePublicMessage(msg),
    sender_username: msg.senderUsername,
    status: msg.status,
    moderation_source: msg.moderationSource ?? null,
    moderation_reason: msg.moderationReason ?? null,
    matched_words: msg.matchedWords,
  };
}

function serializeRoomBase(
  room: LiveRoom,
  realOnline: number,
  now: Date,
  streamConfig: LiveStreamProviderConfig,
) {
  const playback = computeRoomPlaybackState(room, now);
  const displayOnline = computeDisplayCount(
    realOnline,
    room.onlineMultiplier,
    room.onlineBase,
    room.showOnlineCount,
  );
  const displayLikes = computeDisplayCount(
    room.realLikeCount,
    room.likeMultiplier,
    room.likeBase,
    room.showLikeCount,
  );
  const isRtmpLive = room.streamMode === 'rtmp' && playback.effectiveStatus === 'live';
  const streamUrls = isRtmpLive && room.streamName
    ? buildRoomStreamUrls(streamConfig, {
        appName: room.streamAppName,
        streamName: room.streamName,
        customFlvUrl: room.customFlvUrl,
        customHlsUrl: room.customHlsUrl,
        now,
      })
    : null;
  return {
    id: room.id,
    room_code: room.roomCode,
    column_id: room.columnId,
    title: room.title,
    speaker_name: room.speakerName,
    description: room.description,
    cover_url: room.coverUrl,
    layout_mode: room.layoutMode,
    stream_mode: room.streamMode,
    push_status: room.pushStatus,
    push_delay_seconds: room.pushDelaySeconds,
    flv_play_url: streamUrls?.flvPlayUrl ?? '',
    hls_play_url: streamUrls?.hlsPlayUrl ?? '',
    status: room.status,
    effective_status: playback.effectiveStatus,
    visibility_mode: room.visibilityMode,
    scheduled_start_at: room.scheduledStartAt,
    actual_started_at: room.actualStartedAt,
    ended_at: room.endedAt,
    replay_enabled: room.replayEnabled,
    video_duration_seconds: room.videoDurationSeconds,
    playback_offset_seconds: playback.playbackOffsetSeconds,
    countdown_seconds: playback.countdownSeconds,
    server_now: now.getTime(),
    display_online_count: displayOnline,
    show_online_count: room.showOnlineCount,
    display_like_count: displayLikes,
    show_like_count: room.showLikeCount,
    global_mute: room.globalMute,
    announcement: room.announcement,
    pinned_message_id: room.pinnedMessageId,
    danmaku_config: room.danmakuConfig,
    ai_warmup_enabled: room.aiWarmupEnabled,
    sort_order: room.sortOrder,
  };
}

function serializeBroadcasterLock(lock: LiveBroadcasterLock | null | undefined) {
  if (!lock) return null;
  return {
    actor_kind: lock.actorKind,
    actor_id: lock.actorId,
    display_name: lock.displayName,
    started_at: new Date(lock.startedAtMs).toISOString(),
  };
}

function serializeRoomForAdmin(
  room: LiveRoom,
  realOnline: number,
  now: Date,
  streamConfig: LiveStreamProviderConfig,
  activeBroadcaster?: LiveBroadcasterLock | null,
) {
  return {
    ...serializeRoomBase(room, realOnline, now, streamConfig),
    stream_app_name: room.streamAppName,
    stream_name: room.streamName,
    last_push_at: room.lastPushAt,
    last_push_done_at: room.lastPushDoneAt,
    custom_flv_url: room.customFlvUrl,
    custom_hls_url: room.customHlsUrl,
    auto_record_replay: room.autoRecordReplay,
    active_broadcaster: serializeBroadcasterLock(activeBroadcaster),
    visibility_mode: room.visibilityMode,
    allowed_company_ids: room.allowedCompanyIds,
    video_source_type: room.videoSourceType,
    video_url: room.videoUrl,
    video_asset_id: room.videoAssetId,
    video_oss_key: room.videoOssKey,
    online_multiplier: room.onlineMultiplier,
    online_base: room.onlineBase,
    like_multiplier: room.likeMultiplier,
    like_base: room.likeBase,
    real_online_count: realOnline,
    real_like_count: room.realLikeCount,
    peak_real_online: Math.max(room.peakRealOnline, realOnline),
    total_enter_count: room.totalEnterCount,
    ai_warmup_enabled: room.aiWarmupEnabled,
    ai_warmup_frequency: room.aiWarmupFrequency,
    ai_warmup_yield_active: room.aiWarmupYieldActive,
    created_at: room.createdAt,
    updated_at: room.updatedAt,
  };
}

function writeSseHeaders(
  request: FastifyRequest,
  reply: FastifyReply,
  customerWebOrigins: string[] | undefined,
): void {
  const origin = request.headers.origin;
  const headers: Record<string, string> = {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  };
  if (typeof origin === 'string' && origin) {
    const allowed = new Set(customerWebOrigins ?? []);
    const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    if (allowed.has(origin) || isLocal) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Credentials'] = 'true';
      headers.Vary = 'Origin';
    }
  }
  reply.hijack();
  reply.raw.writeHead(200, headers);
}

const allowedLocalMedia = {
  'image/jpeg': { ext: '.jpg', kind: 'image' as const },
  'image/png': { ext: '.png', kind: 'image' as const },
  'image/webp': { ext: '.webp', kind: 'image' as const },
  'image/gif': { ext: '.gif', kind: 'image' as const },
  'video/mp4': { ext: '.mp4', kind: 'video' as const },
  'video/webm': { ext: '.webm', kind: 'video' as const },
};

function hasValidMagic(mime: keyof typeof allowedLocalMedia, header: Buffer): boolean {
  if (mime === 'image/jpeg') return header.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (mime === 'image/png') return header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime === 'image/webp') return header.subarray(0, 4).equals(Buffer.from('RIFF')) && header.subarray(8, 12).equals(Buffer.from('WEBP'));
  if (mime === 'image/gif') {
    const sig = header.subarray(0, 6).toString('ascii');
    return sig === 'GIF87a' || sig === 'GIF89a';
  }
  if (mime === 'video/webm') {
    return header.length >= 4 && header.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  }
  return header.subarray(4, 8).equals(Buffer.from('ftyp'));
}

async function drainPart(part: MultipartFile): Promise<void> {
  for await (const _chunk of part.file) {
    // consume stream
  }
}

export function registerLiveRoutes(
  app: FastifyInstance,
  dependencies: LiveRouteDependencies,
): void {
  const now = dependencies.now ?? (() => new Date());
  const hub = dependencies.hub ?? new LiveRoomHub();
  const rtmpBridge = dependencies.rtmpBridge ?? new LiveRtmpBridge({ log: app.log });
  const aiService = dependencies.aiService ?? createLiveAiService({ apiKey: dependencies.dashscopeApiKey });
  const asrManager = dependencies.asrManager ?? new LiveAsrManager({ apiKey: dependencies.dashscopeApiKey });
  const secureCookies = dependencies.secureCookies ?? false;
  const repo = dependencies.repository;
  const streamConfig = dependencies.streamConfig ?? readLiveStreamConfig(process.env);
  const liveUploadDir = dependencies.uploadDirectory
    ? join(dependencies.uploadDirectory, 'live')
    : undefined;
  const liveWebOrigin = (dependencies.liveWebOrigin ?? 'https://live.example-live.com').replace(/\/+$/, '');
  const publicOrigin = (dependencies.publicOrigin ?? '').replace(/\/+$/, '');
  const oaClient = dependencies.officialAccountClient ?? null;
  const oaAppId = oaClient?.appId?.trim() || 'wxoa-live-default';
  const wechatAppId = dependencies.wechatAppId?.trim() || 'wx-live-default';

  const wechatProfileTokens = new Map<
    string,
    { appId: string; openid: string; unionid: string | null; expiresAt: number }
  >();
  const wechatExchangeTickets = new Map<
    string,
    { appId: string; openid: string; nickname: string; avatarUrl: string | null; expiresAt: number }
  >();
  const wechatOaStates = new Map<
    string,
    { roomCode: string | null; returnPath: string; expiresAt: number }
  >();

  function pruneWechatTokens(nowMs: number): void {
    for (const [key, item] of wechatProfileTokens) {
      if (item.expiresAt <= nowMs) wechatProfileTokens.delete(key);
    }
    for (const [key, item] of wechatExchangeTickets) {
      if (item.expiresAt <= nowMs) wechatExchangeTickets.delete(key);
    }
    for (const [key, item] of wechatOaStates) {
      if (item.expiresAt <= nowMs) wechatOaStates.delete(key);
    }
  }

  function issueWechatTicket(payload: {
    appId: string;
    openid: string;
    nickname: string;
    avatarUrl: string | null;
  }): string {
    const nowMs = now().getTime();
    pruneWechatTokens(nowMs);
    const ticket = createOpaqueToken('livewxt');
    wechatExchangeTickets.set(ticket, {
      ...payload,
      expiresAt: nowMs + WECHAT_EXCHANGE_TICKET_MS,
    });
    return ticket;
  }

  function issueWechatProfileToken(payload: {
    appId: string;
    openid: string;
    unionid: string | null;
  }): string {
    const nowMs = now().getTime();
    pruneWechatTokens(nowMs);
    const token = createOpaqueToken('livewxp');
    wechatProfileTokens.set(token, {
      ...payload,
      expiresAt: nowMs + WECHAT_PROFILE_TOKEN_MS,
    });
    return token;
  }

  // 允许开播台直接以二进制流上传 500ms 实时 WebM 分片用于局域网 HTTP 直播中继
  if (!app.hasContentTypeParser('application/octet-stream')) {
    app.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: 16 * 1024 * 1024 },
      (_req, payload, done) => {
        done(null, payload);
      },
    );
  }

  async function broadcastRoomState(room: LiveRoom): Promise<void> {
    const currentNow = now();
    const realOnline = hub.getRealOnlineCount(room.id);
    const base = serializeRoomBase(room, realOnline, currentNow, streamConfig);
    const allowVideo = base.effective_status === 'live' || base.effective_status === 'replay';
    const pinnedMessage = room.pinnedMessageId
      ? await repo.findMessageById(room.id, room.pinnedMessageId)
      : null;
    const pinnedPayload = pinnedMessage && pinnedMessage.status === 'visible'
      ? serializePublicMessage(pinnedMessage)
      : null;

    hub.broadcastPublic(room.id, 'room_state', {
      ...base,
      video_url: allowVideo ? room.videoUrl : '',
      pinned_message: pinnedPayload,
    });
    hub.broadcastConsoleOnly(room.id, 'console_metrics', {
      real_online_count: realOnline,
      display_online_count: base.display_online_count,
      real_like_count: room.realLikeCount,
      display_like_count: base.display_like_count,
      peak_real_online: Math.max(room.peakRealOnline, realOnline),
      total_enter_count: room.totalEnterCount,
      push_status: room.pushStatus,
      effective_status: base.effective_status,
      status: room.status,
      replay_enabled: room.replayEnabled,
      video_url: room.videoUrl,
    });
  }

  async function flushDueWarmups(room: LiveRoom): Promise<void> {
    const currentNow = now();
    const playback = computeRoomPlaybackState(room, currentNow);
    if (playback.effectiveStatus !== 'live') return;
    const dueScripts = await repo.claimDueWarmupScripts(room.id, playback.playbackOffsetSeconds, currentNow);
    for (const script of dueScripts) {
      const persona = aiService.pickWarmupPersona();
      const msg = await repo.createMessage({
        roomId: room.id,
        msgType: 'warmup',
        senderUserId: null,
        senderUsername: null,
        senderName: script.nickname || persona.nickname || pickRandomWarmupNickname(),
        senderBadge: null,
        senderAvatarUrl: persona.avatarUrl,
        content: script.content,
        status: 'visible',
        matchedWords: [],
        now: currentNow,
      });
      hub.broadcastPublic(room.id, 'message', serializePublicMessage(msg));
    }

    // 共享屏幕直播 AI 实时暖场调度（受控场台总开关、频率与「观众活跃时自动退让」开关控制）
    if (room.streamMode === 'rtmp' && room.aiWarmupEnabled && aiService.enabled) {
      const nowMs = currentNow.getTime();
      const slot = asrManager.tryAcquireWarmupSlot(
        room.id,
        room.aiWarmupFrequency,
        room.aiWarmupYieldActive,
        nowMs,
      );
      if (slot.shouldRun) {
        let sent = false;
        try {
          const recentMsgs = await repo.listMessagesForConsole(room.id, 12);
          const transcript = asrManager.getTranscriptWindow(room.id, nowMs);
          const draft = await aiService.generateRealtimeWarmup({
            roomTitle: room.title,
            roomDescription: room.description,
            speakerName: room.speakerName,
            transcriptWindow: transcript,
            recentMessages: recentMsgs.map((m) => m.content),
          });
          if (draft?.content) {
            const msg = await repo.createMessage({
              roomId: room.id,
              msgType: 'warmup',
              senderUserId: null,
              senderUsername: null,
              senderName: draft.nickname,
              senderBadge: null,
              senderAvatarUrl: draft.avatarUrl,
              content: draft.content,
              status: 'visible',
              matchedWords: [],
              now: now(),
            });
            hub.broadcastPublic(room.id, 'message', serializePublicMessage(msg));
            sent = true;
          }
        } catch {
          // ignore transient AI errors
        } finally {
          asrManager.releaseWarmupSlot(room.id, room.aiWarmupFrequency, sent, now().getTime());
        }
      }
    }
  }

  const STUDIO_INTERRUPT_GRACE_MS = 20_000;
  const INTERRUPT_AUTO_END_MS = 180_000;
  let lastReconcileMs = 0;

  async function reconcileLiveRooms(force = false): Promise<void> {
    const currentNow = now();
    const nowMs = currentNow.getTime();
    if (!force && nowMs - lastReconcileMs < 5_000) return;
    lastReconcileMs = nowMs;

    const allRooms = await repo.listRooms(true);
    for (const room of allRooms) {
      if (room.status === 'draft' || room.status === 'ended') continue;

      // 1. 录播定时开播：视频播完自动将数据库 status 落盘为 ended
      if (room.streamMode === 'recorded' && room.videoDurationSeconds > 0) {
        const pb = computeRoomPlaybackState(room, currentNow);
        if (pb.effectiveStatus === 'ended' || pb.effectiveStatus === 'replay') {
          const updated = await repo.updateRoom(room.id, {
            status: 'ended',
            endedAt: currentNow,
          });
          if (updated) await broadcastRoomState(updated);
        }
        continue;
      }

      // 2. 实时推流：网页演播室意外关页/断连超过 20 秒 -> 先置为「信号中断」等待重连
      if (room.streamMode === 'rtmp' && room.status === 'live') {
        if (room.pushStatus === 'pushing') {
          const rawLock = hub.getBroadcasterRaw(room.id);
          if (
            rawLock &&
            nowMs - rawLock.lastActiveAtMs >= STUDIO_INTERRUPT_GRACE_MS &&
            !hub.hasActiveStudio(room.id)
          ) {
            const updated = await repo.updateRoom(room.id, {
              pushStatus: 'interrupted',
              lastPushDoneAt: currentNow,
            });
            if (updated) {
              await repo.recordStreamEvent({
                roomId: room.id,
                eventType: 'manual_interrupt',
                source: 'admin',
                payload: { reason: 'studio_disconnect_timeout' },
                now: currentNow,
              });
              await broadcastRoomState(updated);
            }
            continue;
          }
        }

        // 3. 实时推流：处于「信号中断」超过 3 分钟未重连 -> 自动结束直播并广播「已结束」
        if (room.pushStatus === 'interrupted') {
          const doneMs = room.lastPushDoneAt ? Date.parse(room.lastPushDoneAt) : NaN;
          if (Number.isFinite(doneMs) && nowMs - doneMs >= INTERRUPT_AUTO_END_MS) {
            hub.releaseBroadcaster(room.id);
            hub.clearRelay(room.id);
            hub.sendToStudio(room.id, 'broadcaster_changed', {
              room_id: room.id,
              active_broadcaster: null,
            });
            const updated = await repo.updateRoom(room.id, {
              status: 'ended',
              pushStatus: 'ended',
              endedAt: currentNow,
              lastPushDoneAt: currentNow,
            });
            if (updated) {
              await repo.recordStreamEvent({
                roomId: room.id,
                eventType: 'publish_done',
                source: 'admin',
                payload: { reason: 'interrupted_auto_end_3m' },
                now: currentNow,
              });
              await broadcastRoomState(updated);
            }
          }
        }
      }
    }
  }

  const warmupTickMs = dependencies.warmupTickMs ?? 2_000;
  let warmupTimer: ReturnType<typeof setInterval> | null = null;
  if (warmupTickMs > 0) {
    warmupTimer = setInterval(() => {
      void (async () => {
        try {
          await reconcileLiveRooms(false);
          asrManager.cleanupIdleConnections(now().getTime());
        } catch {
          // ignore reconcile errors
        }
        const activeIds = hub.getActiveRoomIds();
        for (const roomId of activeIds) {
          try {
            const room = await repo.findRoomById(roomId);
            if (room) await flushDueWarmups(room);
          } catch {
            // ignore tick errors
          }
        }
      })();
    }, warmupTickMs);
    warmupTimer.unref?.();
  }

  app.addHook('onClose', async () => {
    if (warmupTimer) {
      clearInterval(warmupTimer);
      warmupTimer = null;
    }
    hub.stop();
    rtmpBridge.closeAll();
    asrManager.closeAll();
  });

  // ═══════════════════════════════ 1. 站点品牌 & 媒体播放 ═══════════════════════════════

  app.get('/v1/private-content/live/site', async () => {
    const settings = await repo.getSiteSettings();
    return {
      site_name: settings.siteName,
      site_subtitle: settings.siteSubtitle,
      logo_url: settings.logoUrl,
      allow_dev_auth: Boolean(dependencies.allowDevAuth),
      server_now: now().getTime(),
    };
  });

  app.get('/v1/private-content/live/media/:mediaId', async (request, reply) => {
    const mediaId = String((request.params as { mediaId?: string }).mediaId ?? '');
    const asset = await repo.findMediaAssetById(mediaId);
    if (!asset) throw new LiveError('LIVE_NOT_FOUND', 404, '媒体素材不存在');
    if (asset.storageProvider === 'oss' && asset.ossKey) {
      const runtime = dependencies.ossProvider ? await dependencies.ossProvider() : { client: null, uploadEnabled: false };
      if (!runtime.client) throw new LiveError('LIVE_OSS_UNAVAILABLE', 502, '云存储未配置，无法播放');
      return reply.header('Cache-Control', 'public, max-age=300').redirect(runtime.client.playbackUrl(asset.ossKey), 302);
    }
    if (!liveUploadDir) throw new LiveError('LIVE_NOT_FOUND', 404, '本地媒体目录未配置');
    return reply.sendFile(asset.storageKey, liveUploadDir);
  });

  // ═══════════════════════════════ 2. 观众端认证（独立 Cookie，不挤掉 PC/App） ═══════════════════════════════

  app.post('/v1/private-content/live/auth/login', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const body = parseBody(viewerLoginBody, request.body);
    const currentNow = now();
    const account = await dependencies.verifyViewerCredentials(body.username, body.password, currentNow);
    if (!account) {
      throw new LiveError('LIVE_UNAUTHORIZED', 401, '账号或密码错误，或账号服务已到期');
    }
    const token = createOpaqueToken('livev');
    let expiresAt = new Date(currentNow.getTime() + VIEWER_SESSION_MS);
    if (account.expiresAtMs && account.expiresAtMs < expiresAt.getTime()) {
      expiresAt = new Date(account.expiresAtMs);
    }
    const session = await repo.createViewerSession({
      tokenHash: hashToken(token),
      viewerUserId: account.viewerUserId,
      username: account.username,
      displayName: account.displayName,
      companyId: account.companyId,
      companyName: account.companyName,
      accountType: account.accountType,
      expiresAt,
    });
    // 单设备顶号机制（与系统 LoginSessionService 一致）：演示账号豁免，其他账号新登录自动作废旧会话并实时踢下线
    if (account.accountType !== 'demo') {
      await repo.revokeOtherViewerSessions(account.viewerUserId, session.id, currentNow);
      hub.kickViewer(
        account.viewerUserId,
        null,
        LIVE_SESSION_KICKED_MESSAGE,
        LIVE_SESSION_KICKED_CODE,
      );
    }
    setLiveCookie(reply, LIVE_VIEWER_COOKIE, token, expiresAt, secureCookies);
    return { viewer: serializeViewer(session) };
  });

  /** 预留 PC 内嵌免登透传：若当前已有合法的私域/客户端 admin 会话，可直接换取独立直播观众会话 */
  app.post('/v1/private-content/live/auth/pc-bridge', async (request, reply) => {
    const adminSession = await requireAdmin(request, dependencies.adminService);
    if (!adminSession) {
      throw new LiveError('LIVE_UNAUTHORIZED', 401, '未检测到可透传的系统会话');
    }
    const currentNow = now();
    const token = createOpaqueToken('livev');
    const expiresAt = new Date(currentNow.getTime() + VIEWER_SESSION_MS);
    const accountId = adminSession.accountId ?? 'admin';
    const matchClient = /^client-([1-9]\d{0,17})$/.exec(accountId);
    const companyMatch = adminSession.tenantId ? /^client-([1-9]\d{0,17})$/.exec(adminSession.tenantId) : null;
    const session = await repo.createViewerSession({
      tokenHash: hashToken(token),
      viewerUserId: matchClient ? `backend-${matchClient[1]}` : `admin-${accountId}`,
      username: accountId,
      displayName: adminSession.role === 'super' ? '平台管理员' : `成员 ${accountId}`,
      companyId: companyMatch ? companyMatch[1] : (adminSession.tenantId === 'tenant-default' ? '1001' : null),
      companyName: '',
      accountType: 'main',
      expiresAt,
    });
    setLiveCookie(reply, LIVE_VIEWER_COOKIE, token, expiresAt, secureCookies);
    return { viewer: serializeViewer(session) };
  });

  app.post('/v1/private-content/live/auth/logout', async (request, reply) => {
    const token = request.cookies[LIVE_VIEWER_COOKIE];
    if (token) {
      await repo.revokeViewerSession(hashToken(token), now());
    }
    clearLiveCookie(reply, LIVE_VIEWER_COOKIE, secureCookies);
    return { ok: true };
  });

  app.get('/v1/private-content/live/auth/me', async (request, reply) => {
    const viewer = await requireLiveViewer(request, reply, repo, now());
    if (!viewer) return;
    return { viewer: serializeViewer(viewer) };
  });

  // ═══════════════════════════════ 2B. 微信小程序外部观众认证与头像授权（三期） ═══════════════════════════════

  app.post('/v1/private-content/live/auth/wechat/login', {
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
  }, async (request) => {
    if (!dependencies.wechatClient) {
      throw new LiveError('LIVE_INVALID_REQUEST', 400, '服务端未配置微信小程序登录能力');
    }
    const body = parseBody(wechatLoginBody, request.body);
    let identity: { openid: string; unionid?: string };
    try {
      identity = await dependencies.wechatClient.exchangeCode(body.code);
    } catch {
      throw new LiveError('LIVE_UNAUTHORIZED', 401, '微信登录凭证无效或已过期，请重试');
    }
    const existing = await repo.findWechatViewer(wechatAppId, identity.openid);
    const profileCompleted = Boolean(existing && existing.nickname.trim() && existing.avatarUrl);

    let roomMeta: {
      room_code: string;
      title: string;
      speaker_name: string;
      cover_url: string | null;
      visibility_mode: string;
      accessible: boolean;
    } | null = null;
    if (body.room_code) {
      const targetRoom = await repo.findRoomByCode(body.room_code);
      if (targetRoom && targetRoom.status !== 'draft') {
        roomMeta = {
          room_code: targetRoom.roomCode,
          title: targetRoom.title,
          speaker_name: targetRoom.speakerName,
          cover_url: targetRoom.coverUrl,
          visibility_mode: targetRoom.visibilityMode,
          accessible: targetRoom.visibilityMode === 'public',
        };
      }
    }

    if (profileCompleted && existing && !body.force_profile) {
      const ticket = issueWechatTicket({
        appId: wechatAppId,
        openid: identity.openid,
        nickname: existing.nickname,
        avatarUrl: existing.avatarUrl,
      });
      return {
        profile_completed: true,
        ticket,
        profile: {
          nickname: existing.nickname,
          avatar_url: existing.avatarUrl,
        },
        room: roomMeta,
        live_web_origin: liveWebOrigin,
      };
    }

    const profileToken = issueWechatProfileToken({
      appId: wechatAppId,
      openid: identity.openid,
      unionid: identity.unionid ?? null,
    });
    return {
      profile_completed: false,
      profile_token: profileToken,
      profile: existing
        ? { nickname: existing.nickname, avatar_url: existing.avatarUrl }
        : null,
      room: roomMeta,
      live_web_origin: liveWebOrigin,
    };
  });

  app.post('/v1/private-content/live/auth/wechat/avatar', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const authHeader = String(request.headers.authorization ?? '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const tokenEntry = bearer ? wechatProfileTokens.get(bearer) : undefined;
    if (!tokenEntry || tokenEntry.expiresAt <= now().getTime()) {
      throw new LiveError('LIVE_UNAUTHORIZED', 401, '授权会话已过期，请返回重新进入');
    }
    if (!liveUploadDir) {
      throw new LiveError('LIVE_INVALID_REQUEST', 400, '服务端未配置上传目录');
    }
    const part = await request.file();
    if (!part) throw new LiveError('LIVE_MEDIA_INVALID', 400, '请选择头像图片');
    const mime = part.mimetype.split(';')[0].trim().toLowerCase();
    const allowedAvatarTypes: Record<string, string> = {
      'image/jpeg': '.jpg',
      'image/png': '.png',
      'image/webp': '.webp',
    };
    const ext = allowedAvatarTypes[mime];
    if (!ext) {
      await drainPart(part);
      throw new LiveError('LIVE_MEDIA_INVALID', 400, '头像仅支持 JPG / PNG / WebP 格式');
    }
    const mediaId = randomUUID();
    const storageKey = `wx-avatar-${mediaId}${ext}`;
    await mkdir(liveUploadDir, { recursive: true });
    const target = join(liveUploadDir, storageKey);
    let size = 0;
    let firstBytes = Buffer.alloc(0);
    const limiter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > MAX_WECHAT_AVATAR_BYTES) {
          cb(new LiveError('LIVE_MEDIA_TOO_LARGE', 413, '头像大小不能超过 2MB'));
          return;
        }
        if (firstBytes.length < 12) {
          firstBytes = Buffer.concat([firstBytes, chunk]).subarray(0, 12);
        }
        cb(null, chunk);
      },
    });
    try {
      await pipeline(part.file, limiter, createWriteStream(target, { flags: 'wx', mode: 0o640 }));
      if (part.file.truncated || !hasValidMagic(mime as keyof typeof allowedLocalMedia, firstBytes)) {
        throw new LiveError('LIVE_MEDIA_INVALID', 400, '头像文件内容与格式不匹配');
      }
      const asset = await repo.createMediaAsset({
        id: mediaId,
        kind: 'image',
        storageProvider: 'local',
        ossKey: null,
        storageKey,
        publicUrl: `/v1/private-content/live/media/${mediaId}`,
        mimeType: mime,
        sizeBytes: size,
        durationSeconds: null,
      });
      return reply.status(201).send({
        avatar_url: asset.publicUrl,
      });
    } catch (error) {
      await rm(target, { force: true });
      throw error;
    }
  });

  app.post('/v1/private-content/live/auth/wechat/profile', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (request) => {
    const body = parseBody(wechatProfileBody, request.body);
    const currentMs = now().getTime();
    pruneWechatTokens(currentMs);
    const tokenEntry = wechatProfileTokens.get(body.profile_token);
    if (!tokenEntry || tokenEntry.expiresAt <= currentMs) {
      throw new LiveError('LIVE_UNAUTHORIZED', 401, '授权会话已过期，请重新打开小程序');
    }
    const saved = await repo.upsertWechatViewer({
      appId: tokenEntry.appId,
      openid: tokenEntry.openid,
      unionid: tokenEntry.unionid,
      nickname: body.nickname,
      avatarUrl: body.avatar_url,
    });
    wechatProfileTokens.delete(body.profile_token);
    const ticket = issueWechatTicket({
      appId: saved.appId,
      openid: saved.openid,
      nickname: saved.nickname,
      avatarUrl: saved.avatarUrl,
    });
    return {
      ok: true,
      ticket,
      profile: {
        nickname: saved.nickname,
        avatar_url: saved.avatarUrl,
      },
      live_web_origin: liveWebOrigin,
    };
  });

  app.post('/v1/private-content/live/auth/wechat/exchange', {
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const body = parseBody(wechatExchangeBody, request.body);
    const currentNow = now();
    const currentMs = currentNow.getTime();
    pruneWechatTokens(currentMs);
    const entry = wechatExchangeTickets.get(body.ticket);
    if (!entry || entry.expiresAt <= currentMs) {
      throw new LiveError('LIVE_UNAUTHORIZED', 401, '微信入场凭证已失效，请重新从小程序打开');
    }
    // 一次性消费，防止重放
    wechatExchangeTickets.delete(body.ticket);

    const token = createOpaqueToken('livev');
    const expiresAt = new Date(currentMs + VIEWER_SESSION_MS);
    const shortOpenid = entry.openid.slice(-8);
    const session = await repo.createViewerSession({
      tokenHash: hashToken(token),
      viewerUserId: `wx-${entry.openid}`,
      username: `wx_${shortOpenid}`,
      displayName: entry.nickname,
      avatarUrl: entry.avatarUrl,
      companyId: null,
      companyName: '微信观众',
      accountType: 'wechat',
      expiresAt,
    });
    setLiveCookie(reply, LIVE_VIEWER_COOKIE, token, expiresAt, secureCookies);
    return { viewer: serializeViewer(session) };
  });

  // ═══════════════════════════════ 2C. 微信服务号 H5 网页授权与 JS-SDK 分享（方案 A） ═══════════════════════════════

  function sanitizeLiveReturnPath(raw: unknown, roomCode: string | null): string {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed.startsWith('/') && !trimmed.startsWith('//') && trimmed.length <= 256) {
        return trimmed;
      }
    }
    return roomCode ? `/room/${encodeURIComponent(roomCode)}` : '/';
  }

  function appendQueryParam(url: string, key: string, value: string): string {
    const hashIdx = url.indexOf('#');
    const base = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
    const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}${hash}`;
  }

  app.get('/v1/private-content/live/auth/wechat-oa/start', {
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const q = request.query as { room?: unknown; return_to?: unknown };
    const rawRoom = typeof q.room === 'string' ? q.room.trim() : '';
    const roomCode = roomCodePattern.test(rawRoom) ? rawRoom : null;
    const returnPath = sanitizeLiveReturnPath(q.return_to, roomCode);
    const loginFallback = (reason: string) =>
      reply.header('Cache-Control', 'no-store').redirect(
        `${liveWebOrigin}/login?redirect=${encodeURIComponent(returnPath)}&oa_error=${encodeURIComponent(reason)}`,
        302,
      );

    if (!oaClient || !publicOrigin) {
      return loginFallback('unavailable');
    }

    if (roomCode) {
      const room = await repo.findRoomByCode(roomCode);
      if (!room || room.status === 'draft') {
        return loginFallback('not_found');
      }
      if (room.visibilityMode !== 'public') {
        return loginFallback('not_public');
      }
    }

    const nowMs = now().getTime();
    pruneWechatTokens(nowMs);
    const state = createOpaqueToken('liveoa');
    wechatOaStates.set(state, {
      roomCode,
      returnPath,
      expiresAt: nowMs + WECHAT_OA_STATE_MS,
    });

    const redirectUri = `${publicOrigin}/v1/private-content/live/auth/wechat-oa/callback`;
    return reply
      .header('Cache-Control', 'no-store')
      .redirect(oaClient.authorizeUrl(state, redirectUri, 'snsapi_userinfo'), 302);
  });

  app.get('/v1/private-content/live/auth/wechat-oa/callback', {
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const q = request.query as { code?: unknown; state?: unknown };
    const state = typeof q.state === 'string' ? q.state.trim() : '';
    const code = typeof q.code === 'string' ? q.code.trim() : '';

    const nowMs = now().getTime();
    pruneWechatTokens(nowMs);
    const entry = state ? wechatOaStates.get(state) : undefined;
    if (entry) wechatOaStates.delete(state);

    const returnPath = entry?.returnPath ?? '/';
    const loginFallback = (reason: string) =>
      reply.header('Cache-Control', 'no-store').redirect(
        `${liveWebOrigin}/login?redirect=${encodeURIComponent(returnPath)}&oa_error=${encodeURIComponent(reason)}`,
        302,
      );

    if (!oaClient) return loginFallback('unavailable');
    if (!entry || entry.expiresAt <= nowMs) return loginFallback('expired');
    if (!code || code.length > 256) return loginFallback('declined');

    let grant: { accessToken: string; openid: string; isSnapshotUser?: boolean };
    try {
      grant = await oaClient.exchangeCode(code);
    } catch (err) {
      request.log.warn({ err: err instanceof Error ? err.message : String(err) }, 'live wechat-oa exchangeCode failed');
      return loginFallback('failed');
    }

    const existing = await repo.findWechatViewer(oaAppId, grant.openid);
    let nickname = existing?.nickname?.trim() || `微信观众_${grant.openid.slice(-4)}`;
    let avatarUrl: string | null = existing?.avatarUrl ?? null;

    try {
      const profile = await oaClient.fetchProfile(grant.accessToken, grant.openid);
      if (profile.nickname.trim()) {
        nickname = profile.nickname.trim().slice(0, 32);
      }
      if (profile.avatarUrl && liveUploadDir) {
        try {
          const downloaded = await oaClient.downloadAvatar(profile.avatarUrl);
          const mimeByExt: Record<'.jpg' | '.png' | '.webp', string> = {
            '.jpg': 'image/jpeg',
            '.png': 'image/png',
            '.webp': 'image/webp',
          };
          const mediaId = randomUUID();
          const storageKey = `wxoa-avatar-${mediaId}${downloaded.extension}`;
          await mkdir(liveUploadDir, { recursive: true });
          const target = join(liveUploadDir, storageKey);
          await writeFile(target, downloaded.bytes, { mode: 0o640 });
          const asset = await repo.createMediaAsset({
            id: mediaId,
            kind: 'image',
            storageProvider: 'local',
            ossKey: null,
            storageKey,
            publicUrl: `/v1/private-content/live/media/${mediaId}`,
            mimeType: mimeByExt[downloaded.extension],
            sizeBytes: downloaded.bytes.length,
            durationSeconds: null,
          });
          avatarUrl = asset.publicUrl;
        } catch (avatarErr) {
          request.log.warn(
            { err: avatarErr instanceof Error ? avatarErr.message : String(avatarErr) },
            'live wechat-oa avatar download failed, keeping fallback',
          );
        }
      }
    } catch (profileErr) {
      request.log.warn(
        { err: profileErr instanceof Error ? profileErr.message : String(profileErr) },
        'live wechat-oa fetchProfile fallback',
      );
    }

    const saved = await repo.upsertWechatViewer({
      appId: oaAppId,
      openid: grant.openid,
      unionid: null,
      nickname,
      avatarUrl,
    });

    const ticket = issueWechatTicket({
      appId: saved.appId,
      openid: saved.openid,
      nickname: saved.nickname,
      avatarUrl: saved.avatarUrl,
    });

    const targetUrl = appendQueryParam(`${liveWebOrigin}${returnPath}`, 'wx_ticket', ticket);
    return reply.header('Cache-Control', 'no-store').redirect(targetUrl, 302);
  });

  app.get('/v1/private-content/live/auth/wechat-oa/jsconfig', {
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
  }, async (request) => {
    const rawUrl = String((request.query as { url?: unknown }).url ?? '').trim();
    const cleanUrl = rawUrl.split('#')[0] ?? '';
    if (!oaClient?.signJsSdk || !cleanUrl || (!cleanUrl.startsWith(`${liveWebOrigin}/`) && cleanUrl !== liveWebOrigin)) {
      return { enabled: false };
    }
    try {
      const signed = await oaClient.signJsSdk(cleanUrl);
      return {
        enabled: true,
        ...signed,
      };
    } catch (err) {
      request.log.warn({ err: err instanceof Error ? err.message : String(err) }, 'live wechat-oa jsconfig failed');
      return { enabled: false };
    }
  });

  app.get('/v1/private-content/live/admin/rooms/:roomId/wechat-share', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播场次不存在');

    const webUrl = `${liveWebOrigin}/room/${encodeURIComponent(room.roomCode)}`;
    const oaEnabled = Boolean(oaClient && publicOrigin);
    const oauthEntryUrl = oaEnabled
      ? `${publicOrigin}/v1/private-content/live/auth/wechat-oa/start?room=${encodeURIComponent(room.roomCode)}`
      : null;

    return {
      room_id: room.id,
      room_code: room.roomCode,
      room_title: room.title,
      speaker_name: room.speakerName,
      scheduled_start_at: room.scheduledStartAt,
      room_description: room.description,
      cover_url: room.coverUrl,
      visibility_mode: room.visibilityMode,
      is_public: room.visibilityMode === 'public',
      share_mode: 'wechat_oa_h5',
      wechat_oa_enabled: oaEnabled,
      web_url: webUrl,
      oauth_entry_url: oauthEntryUrl,
    };
  });

  // ═══════════════════════════════ 3. 观众观看大厅 & 系列专栏 ═══════════════════════════════

  app.get('/v1/private-content/live/lobby', async (request, reply) => {
    const viewer = await requireLiveViewer(request, reply, repo, now());
    if (!viewer) return;
    await reconcileLiveRooms(false);
    const currentNow = now();
    const [site, allRooms, columns, adminActor] = await Promise.all([
      repo.getSiteSettings(),
      repo.listRooms(false),
      repo.listColumns(false),
      resolveLiveAdminActor(request, dependencies.adminService, repo, currentNow, dependencies.superAccountConfig),
    ]);

    const admin_entry = adminActor
      ? adminActor.role === 'super'
        ? { role: 'super' as const, label: '管理后台', path: '/admin/rooms' }
        : { role: 'operator' as const, label: '控场台', path: '/admin/console' }
      : null;

    const visibleRooms = allRooms
      .filter((room) => canViewerAccessRoom(room, viewer, dependencies.superAccountConfig?.companyIds))
      .map((room) => {
        const realOnline = hub.getRealOnlineCount(room.id);
        return serializeRoomBase(room, realOnline, currentNow, streamConfig);
      });

    const live = visibleRooms.filter((r) => r.effective_status === 'live');
    const upcoming = visibleRooms
      .filter((r) => r.effective_status === 'preview')
      .sort((a, b) => a.scheduled_start_at.localeCompare(b.scheduled_start_at));
    const replays = visibleRooms.filter((r) => r.effective_status === 'replay' || r.effective_status === 'ended');

    const countByColumn = new Map<string, number>();
    for (const r of visibleRooms) {
      if (r.column_id) countByColumn.set(r.column_id, (countByColumn.get(r.column_id) ?? 0) + 1);
    }

    return {
      site: {
        site_name: site.siteName,
        site_subtitle: site.siteSubtitle,
        logo_url: site.logoUrl,
      },
      viewer: serializeViewer(viewer),
      admin_entry,
      live,
      upcoming,
      replays,
      columns: columns.map((c) => ({
        id: c.id,
        title: c.title,
        description: c.description,
        cover_url: c.coverUrl,
        sort_order: c.sortOrder,
        room_count: countByColumn.get(c.id) ?? 0,
      })),
    };
  });

  app.get('/v1/private-content/live/columns/:columnId', async (request, reply) => {
    const viewer = await requireLiveViewer(request, reply, repo, now());
    if (!viewer) return;
    const columnId = String((request.params as { columnId?: string }).columnId ?? '');
    const column = await repo.findColumnById(columnId);
    if (!column || column.status !== 'published') {
      throw new LiveError('LIVE_NOT_FOUND', 404, '专栏不存在');
    }
    const currentNow = now();
    const allRooms = await repo.listRooms(false);
    const rooms = allRooms
      .filter((r) => r.columnId === column.id && canViewerAccessRoom(r, viewer, dependencies.superAccountConfig?.companyIds))
      .map((r) => serializeRoomBase(r, hub.getRealOnlineCount(r.id), currentNow, streamConfig));

    return {
      column: {
        id: column.id,
        title: column.title,
        description: column.description,
        cover_url: column.coverUrl,
        sort_order: column.sortOrder,
      },
      rooms,
    };
  });

  // ═══════════════════════════════ 4. 观众房间详情 / SSE / 评论 / 点赞 / 心跳 ═══════════════════════════════

  /** 未登录前打开分享链接展示的轻量预告卡片信息（不暴露视频地址与聊天内容） */
  app.get('/v1/private-content/live/rooms/:roomCode/public', async (request) => {
    const roomCode = String((request.params as { roomCode?: string }).roomCode ?? '');
    const room = await repo.findRoomByCode(roomCode);
    if (!room || room.status === 'draft') {
      throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    }
    const currentNow = now();
    const playback = computeRoomPlaybackState(room, currentNow);
    return {
      room: {
        room_code: room.roomCode,
        title: room.title,
        speaker_name: room.speakerName,
        description: room.description,
        cover_url: room.coverUrl,
        layout_mode: room.layoutMode,
        scheduled_start_at: room.scheduledStartAt,
        effective_status: playback.effectiveStatus,
        countdown_seconds: playback.countdownSeconds,
        visibility_mode: room.visibilityMode,
        is_public: room.visibilityMode === 'public',
        wechat_oa_enabled: Boolean(oaClient && publicOrigin),
        server_now: currentNow.getTime(),
      },
    };
  });

  async function resolveAuthorizedViewerRoom(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<{ viewer: LiveViewerSession; room: LiveRoom } | null> {
    const viewer = await requireLiveViewer(request, reply, repo, now());
    if (!viewer) return null;
    const roomCode = String((request.params as { roomCode?: string }).roomCode ?? '');
    const room = await repo.findRoomByCode(roomCode);
    if (!room || room.status === 'draft') {
      throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在或未发布');
    }
    if (!canViewerAccessRoom(room, viewer, dependencies.superAccountConfig?.companyIds)) {
      throw new LiveError(
        'LIVE_FORBIDDEN',
        403,
        viewer.accountType === 'wechat'
          ? '本场直播仅限企业内部系统账号观看'
          : '本场直播仅对指定客户企业开放',
      );
    }
    const bans = await repo.findActiveBanForViewer(viewer.viewerUserId, room.id);
    if (bans.kicked) {
      throw new LiveError('LIVE_BANNED', 403, bans.kicked.reason || '您已被移出该直播间，无法进入');
    }
    return { viewer, room };
  }

  app.get('/v1/private-content/live/rooms/:roomCode', async (request, reply) => {
    const resolved = await resolveAuthorizedViewerRoom(request, reply);
    if (!resolved) return;
    const { viewer, room } = resolved;
    await flushDueWarmups(room);
    const currentNow = now();
    const realOnline = hub.getRealOnlineCount(room.id);
    const base = serializeRoomBase(room, realOnline, currentNow, streamConfig);
    const [messages, bans, pinnedMsg, column] = await Promise.all([
      repo.listMessagesForViewer(room.id, viewer.viewerUserId, 150),
      repo.findActiveBanForViewer(viewer.viewerUserId, room.id),
      room.pinnedMessageId ? repo.findMessageById(room.id, room.pinnedMessageId) : Promise.resolve(null),
      room.columnId ? repo.findColumnById(room.columnId) : Promise.resolve(null),
    ]);

    const allowVideo = base.effective_status === 'live' || base.effective_status === 'replay';

    return {
      room: {
        ...base,
        video_url: allowVideo ? room.videoUrl : '',
        column: column ? { id: column.id, title: column.title } : null,
        pinned_message: pinnedMsg && pinnedMsg.status === 'visible' ? serializePublicMessage(pinnedMsg) : null,
      },
      viewer: {
        ...serializeViewer(viewer),
        is_muted: Boolean(bans.muted),
        mute_reason: bans.muted?.reason ?? '',
      },
      messages: messages.map(serializePublicMessage),
    };
  });

  app.get('/v1/private-content/live/rooms/:roomCode/stream', async (request, reply) => {
    const resolved = await resolveAuthorizedViewerRoom(request, reply);
    if (!resolved) return;
    const { viewer, room } = resolved;

    writeSseHeaders(request, reply, dependencies.customerWebOrigins);

    const clientId = randomUUID();
    const client = {
      id: clientId,
      roomId: room.id,
      kind: 'viewer' as const,
      viewerUserId: viewer.viewerUserId,
      res: reply.raw,
    };
    const realOnline = hub.addClient(client);
    const currentNow = now();
    await Promise.all([
      repo.recordRoomEnterAndPeak(room.id, realOnline),
      repo.recordViewerEnter({ roomId: room.id, viewer, now: currentNow }),
    ]);

    hub.sendToClient(client, 'connected', {
      room_id: room.id,
      client_id: clientId,
      studio_active: hub.hasActiveStudio(room.id),
      server_now: currentNow.getTime(),
    });
    const refreshedRoom = (await repo.findRoomById(room.id)) ?? room;
    await broadcastRoomState(refreshedRoom);
    await flushDueWarmups(refreshedRoom);

    request.raw.on('close', () => {
      hub.removeClient(room.id, clientId);
      void repo.findRoomById(room.id).then((latest) => {
        if (latest) return broadcastRoomState(latest);
      }).catch(() => {});
    });
  });

  app.post('/v1/private-content/live/rooms/:roomCode/heartbeat', async (request, reply) => {
    const resolved = await resolveAuthorizedViewerRoom(request, reply);
    if (!resolved) return;
    const body = parseBody(heartbeatBody, request.body);
    await repo.recordViewerHeartbeat({
      roomId: resolved.room.id,
      viewer: resolved.viewer,
      deltaSeconds: body.delta_seconds,
      now: now(),
    });
    const currentNow = now();
    const playback = computeRoomPlaybackState(resolved.room, currentNow);
    return {
      ok: true,
      server_now: currentNow.getTime(),
      effective_status: playback.effectiveStatus,
      playback_offset_seconds: playback.playbackOffsetSeconds,
    };
  });

  app.post('/v1/private-content/live/rooms/:roomCode/messages', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const resolved = await resolveAuthorizedViewerRoom(request, reply);
    if (!resolved) return;
    const { viewer, room } = resolved;
    const body = parseBody(viewerMessageBody, request.body);

    const bans = await repo.findActiveBanForViewer(viewer.viewerUserId, room.id);
    if (bans.kicked) {
      throw new LiveError('LIVE_BANNED', 403, bans.kicked.reason || '您已被移出直播间');
    }
    if (bans.muted) {
      throw new LiveError('LIVE_MUTED', 403, bans.muted.reason || '您已被禁言，暂时无法发言');
    }
    if (room.globalMute) {
      throw new LiveError('LIVE_GLOBAL_MUTED', 403, '当前直播间已开启全体禁言');
    }

    const [siteSettings, customWords] = await Promise.all([
      repo.getSiteSettings(),
      repo.listEffectiveWordsForRoom(room.id),
    ]);
    const matched = matchSensitiveWords(body.content, customWords, siteSettings.builtinWordsEnabled);
    let isShadowHidden = matched.length > 0;
    let moderationSource: 'keyword' | 'ai' | null = matched.length > 0 ? 'keyword' : null;
    let moderationReason: string | null = matched.length > 0 ? `命中敏感词：${matched.join('、')}` : null;

    // 第二级：未命中本地敏感词时，若开启 AI 语义屏蔽，调用阿里云百炼 qwen3.8-flash 做语义风控
    if (!isShadowHidden && siteSettings.aiModerationEnabled && aiService.enabled) {
      const aiCheck = await aiService.moderateComment({
        content: body.content,
        roomTitle: room.title,
        level: siteSettings.aiModerationLevel,
        customRules: siteSettings.aiModerationRules,
      });
      if (aiCheck.blocked) {
        isShadowHidden = true;
        moderationSource = 'ai';
        moderationReason = aiCheck.reason || 'AI 判定为不友好或负面评论';
      }
    }

    const msg = await repo.createMessage({
      roomId: room.id,
      msgType: 'viewer',
      senderUserId: viewer.viewerUserId,
      senderUsername: viewer.username,
      senderName: viewer.displayName,
      senderBadge: null,
      senderAvatarUrl: viewer.avatarUrl ?? null,
      content: body.content,
      status: isShadowHidden ? 'shadow_hidden' : 'visible',
      moderationSource,
      moderationReason,
      matchedWords: matched,
      now: now(),
    });

    if (isShadowHidden) {
      // 自见屏蔽：不向其他观众广播，只向控场台推送标红告警
      hub.broadcastConsoleOnly(room.id, 'message', serializeConsoleMessage(msg));
    } else {
      asrManager.recordRealViewerMessage(room.id, now().getTime());
      hub.broadcastPublic(room.id, 'message', serializePublicMessage(msg));
    }

    // 返回给发言人自己看时表现完全正常（自见屏蔽体验）
    return reply.status(201).send({
      message: serializePublicMessage(msg),
    });
  });

  app.post('/v1/private-content/live/rooms/:roomCode/like', {
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const resolved = await resolveAuthorizedViewerRoom(request, reply);
    if (!resolved) return;
    const body = parseBody(likeBody, request.body);
    const realLikes = await repo.incrementRoomLike(resolved.room.id, body.count);
    const updatedRoom = (await repo.findRoomById(resolved.room.id)) ?? { ...resolved.room, realLikeCount: realLikes };
    const displayLikes = computeDisplayCount(
      updatedRoom.realLikeCount,
      updatedRoom.likeMultiplier,
      updatedRoom.likeBase,
      updatedRoom.showLikeCount,
    );
    await broadcastRoomState(updatedRoom);
    hub.broadcastPublic(resolved.room.id, 'like_burst', {
      room_id: resolved.room.id,
      count: body.count,
      sender_user_id: resolved.viewer.viewerUserId,
      display_like_count: displayLikes,
    });
    return { display_like_count: displayLikes };
  });

  // ═══════════════════════════════ 5. 场控/助教登录 & 后台身份识别 ═══════════════════════════════

  app.post('/v1/private-content/live/admin/login', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const raw = (request.body ?? {}) as { username?: unknown; password?: unknown };
    const username = typeof raw.username === 'string' && raw.username.trim() ? raw.username.trim() : 'admin';
    const password = typeof raw.password === 'string' ? raw.password : '';
    const session = await dependencies.adminService.login(username, password);
    if (!session) {
      throw new LiveError('LIVE_UNAUTHORIZED', 401, '超管账号或密码不正确');
    }
    if (session.role !== 'super') {
      throw new LiveError('LIVE_FORBIDDEN', 403, '仅平台超管可登录直播管理后台');
    }
    clearLiveCookie(reply, LIVE_OPERATOR_COOKIE, secureCookies);
    reply.setCookie(COOKIE_NAME, session.token, {
      httpOnly: true,
      sameSite: secureCookies ? 'none' : 'lax',
      secure: secureCookies,
      path: '/',
      expires: session.expiresAt,
    });
    return {
      actor: {
        role: 'super',
        id: session.accountId ?? 'admin',
        username: 'admin',
        display_name: '平台超管',
        badge_label: '主持人',
      },
    };
  });

  app.post('/v1/private-content/live/admin/logout', async (request, reply) => {
    const token = request.cookies[COOKIE_NAME];
    if (token) {
      await dependencies.adminService.logout(token);
    }
    reply.clearCookie(COOKIE_NAME, {
      httpOnly: true,
      sameSite: secureCookies ? 'none' : 'lax',
      secure: secureCookies,
      path: '/',
    });
    let viewerLoggedOut = false;
    // 若当前并非通过独立超管账号登录，而是由内部白名单主账号免二次登录进入后台，
    // 点击后台「退出」时同步注销该主账号会话，避免退出后仍留在超管态。
    if (!token && dependencies.superAccountConfig) {
      const currentNow = now();
      const viewer = await authenticateLiveViewer(request, repo, currentNow);
      if (viewer && isSuperViewerSession(viewer, dependencies.superAccountConfig)) {
        const viewerToken = request.cookies[LIVE_VIEWER_COOKIE];
        if (viewerToken) {
          await repo.revokeViewerSession(hashToken(viewerToken), currentNow);
        }
        clearLiveCookie(reply, LIVE_VIEWER_COOKIE, secureCookies);
        viewerLoggedOut = true;
      }
    }
    return { ok: true, viewer_logged_out: viewerLoggedOut };
  });

  app.post('/v1/private-content/live/operator/login', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const body = parseBody(operatorLoginBody, request.body);
    const operator = await repo.findOperatorByUsername(body.username);
    if (!operator || !operator.active || !operator.passwordScrypt) {
      throw new LiveError('LIVE_UNAUTHORIZED', 401, '场控账号或密码错误，或账号已停用');
    }
    const valid = await verifyLivePassword(body.password, operator.passwordScrypt);
    if (!valid) {
      throw new LiveError('LIVE_UNAUTHORIZED', 401, '场控账号或密码错误');
    }
    const currentNow = now();
    const token = createOpaqueToken('liveop');
    const expiresAt = new Date(currentNow.getTime() + OPERATOR_SESSION_MS);
    const opTokenHash = hashToken(token);
    await repo.createOperatorSession({
      tokenHash: opTokenHash,
      operatorId: operator.id,
      expiresAt,
    });
    await repo.revokeOtherOperatorSessions(operator.id, opTokenHash, currentNow);
    reply.clearCookie(COOKIE_NAME, {
      httpOnly: true,
      sameSite: secureCookies ? 'none' : 'lax',
      secure: secureCookies,
      path: '/',
    });
    setLiveCookie(reply, LIVE_OPERATOR_COOKIE, token, expiresAt, secureCookies);
    return {
      actor: {
        role: 'operator',
        id: operator.id,
        username: operator.username,
        display_name: operator.displayName,
        badge_label: operator.badgeLabel,
      },
    };
  });

  app.post('/v1/private-content/live/operator/logout', async (request, reply) => {
    const token = request.cookies[LIVE_OPERATOR_COOKIE];
    const currentNow = now();
    if (token) {
      await repo.revokeOperatorSession(hashToken(token), currentNow);
    }
    clearLiveCookie(reply, LIVE_OPERATOR_COOKIE, secureCookies);
    let viewerLoggedOut = false;
    if (!token) {
      const viewer = await authenticateLiveViewer(request, repo, currentNow);
      if (viewer) {
        const boundOp = await repo.findOperatorByUsername(viewer.username);
        if (boundOp && boundOp.active) {
          const viewerToken = request.cookies[LIVE_VIEWER_COOKIE];
          if (viewerToken) {
            await repo.revokeViewerSession(hashToken(viewerToken), currentNow);
          }
          clearLiveCookie(reply, LIVE_VIEWER_COOKIE, secureCookies);
          viewerLoggedOut = true;
        }
      }
    }
    return { ok: true, viewer_logged_out: viewerLoggedOut };
  });

  app.get('/v1/private-content/live/admin/me', async (request, reply) => {
    const actor = await resolveLiveAdminActor(request, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) {
      return reply.status(401).send({
        error: { code: 'LIVE_UNAUTHORIZED', message: '请先登录直播管理后台' },
      });
    }
    return {
      actor: {
        role: actor.role,
        id: actor.id,
        username: actor.username,
        display_name: actor.displayName,
        badge_label: actor.badgeLabel,
      },
    };
  });

  // ═══════════════════════════════ 6. 平台超管专属管理接口 ═══════════════════════════════

  app.get('/v1/private-content/live/admin/site', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const settings = await repo.getSiteSettings();
    return {
      site_name: settings.siteName,
      site_subtitle: settings.siteSubtitle,
      logo_url: settings.logoUrl,
      builtin_words_enabled: settings.builtinWordsEnabled,
      builtin_words: BUILTIN_SENSITIVE_WORDS,
      ai_moderation_enabled: settings.aiModerationEnabled,
      ai_moderation_level: settings.aiModerationLevel,
      ai_moderation_rules: settings.aiModerationRules,
      ai_available: aiService.enabled,
      ai_moderation_model: aiService.moderationModel,
      updated_at: settings.updatedAt,
    };
  });

  app.put('/v1/private-content/live/admin/site', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const body = parseBody(siteUpdateBody, request.body);
    if (
      (body.builtin_words_enabled !== undefined ||
        body.ai_moderation_enabled !== undefined ||
        body.ai_moderation_level !== undefined ||
        body.ai_moderation_rules !== undefined) &&
      actor.role !== 'super'
    ) {
      throw new LiveError('LIVE_FORBIDDEN', 403, '仅平台超管可修改全局敏感词与 AI 语义审核配置');
    }
    const updated = await repo.updateSiteSettings({
      siteName: body.site_name,
      siteSubtitle: body.site_subtitle,
      logoUrl: body.logo_url,
      builtinWordsEnabled: body.builtin_words_enabled,
      aiModerationEnabled: body.ai_moderation_enabled,
      aiModerationLevel: body.ai_moderation_level,
      aiModerationRules: body.ai_moderation_rules,
    });
    return {
      site_name: updated.siteName,
      site_subtitle: updated.siteSubtitle,
      logo_url: updated.logoUrl,
      builtin_words_enabled: updated.builtinWordsEnabled,
      ai_moderation_enabled: updated.aiModerationEnabled,
      ai_moderation_level: updated.aiModerationLevel,
      ai_moderation_rules: updated.aiModerationRules,
      ai_available: aiService.enabled,
      ai_moderation_model: aiService.moderationModel,
      updated_at: updated.updatedAt,
    };
  });

  // ── 媒体上传：OSS 直传凭证 + 确认 + 本地上传回退（超管与场控均可用于封面/视频/Logo）──
  app.post('/v1/private-content/live/admin/media/oss-ticket', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const runtime = dependencies.ossProvider ? await dependencies.ossProvider() : { client: null, uploadEnabled: false };
    if (!runtime.client || !runtime.uploadEnabled) {
      throw new LiveError('LIVE_OSS_NOT_ENABLED', 404, '未启用阿里云 OSS 直传');
    }
    const body = parseBody(ossTicketBody, request.body);
    const ext = extname(body.filename).toLowerCase();
    if (ext !== '.mp4') {
      throw new LiveError('LIVE_MEDIA_INVALID', 400, 'OSS 直传仅支持 .mp4 视频文件');
    }
    const maxBytes = Math.max(runtime.client.maxVideoBytes, MAX_OSS_LIVE_VIDEO_BYTES);
    if (body.size_bytes !== undefined && body.size_bytes > maxBytes) {
      throw new LiveError('LIVE_MEDIA_TOO_LARGE', 413, '视频文件超过上传大小上限');
    }
    const mediaId = randomUUID();
    const key = `${runtime.client.keyPrefix}/live/incoming/${mediaId}.mp4`;
    const ticket = runtime.client.createUploadTicket({
      key,
      contentType: 'video/mp4',
      maxBytes,
      now: now(),
    });
    return reply.status(201).send({
      media_id: mediaId,
      upload: { url: ticket.url, fields: ticket.fields },
      expires_at: ticket.expiresAt,
      max_bytes: maxBytes,
    });
  });

  app.post('/v1/private-content/live/admin/media/oss-complete', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const runtime = dependencies.ossProvider ? await dependencies.ossProvider() : { client: null, uploadEnabled: false };
    if (!runtime.client) {
      throw new LiveError('LIVE_OSS_NOT_ENABLED', 404, '未启用阿里云 OSS 直传');
    }
    const oss = runtime.client;
    const body = parseBody(ossCompleteBody, request.body);
    const existing = await repo.findMediaAssetById(body.media_id);
    if (existing) {
      return {
        media_id: existing.id,
        media_url: existing.publicUrl,
        oss_key: existing.ossKey,
        size_bytes: existing.sizeBytes,
        duration_seconds: existing.durationSeconds,
      };
    }

    const incomingKey = `${oss.keyPrefix}/live/incoming/${body.media_id}.mp4`;
    const finalKey = `${oss.keyPrefix}/live/media/${body.media_id}.mp4`;
    try {
      const info = await oss.headObject(incomingKey);
      if (!info || info.size <= 0) {
        throw new LiveError('LIVE_NOT_FOUND', 404, '未在 OSS 找到已上传的视频文件');
      }
      const head = await oss.readHead(incomingKey, 12);
      if (!head.subarray(4, 8).equals(Buffer.from('ftyp'))) {
        await oss.deleteObject(incomingKey).catch(() => {});
        throw new LiveError('LIVE_MEDIA_INVALID', 400, '文件不是有效的 MP4 视频');
      }
      await oss.copyObject(incomingKey, finalKey);
      const asset = await repo.createMediaAsset({
        id: body.media_id,
        kind: 'video',
        storageProvider: 'oss',
        ossKey: finalKey,
        storageKey: `oss:${finalKey}`,
        publicUrl: `/v1/private-content/live/media/${body.media_id}`,
        mimeType: 'video/mp4',
        sizeBytes: info.size,
        durationSeconds: body.duration_seconds ?? null,
      });
      await oss.deleteObject(incomingKey).catch(() => {});
      return reply.status(201).send({
        media_id: asset.id,
        media_url: asset.publicUrl,
        oss_key: asset.ossKey,
        size_bytes: asset.sizeBytes,
        duration_seconds: asset.durationSeconds,
      });
    } catch (error) {
      if (error instanceof LiveError) throw error;
      if (error instanceof OssError) {
        throw new LiveError('LIVE_OSS_UNAVAILABLE', 502, '阿里云 OSS 暂时不可用，请稍后重试');
      }
      throw error;
    }
  });

  app.post('/v1/private-content/live/admin/media/upload', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    if (!liveUploadDir) {
      throw new LiveError('LIVE_INVALID_REQUEST', 400, '服务端未配置上传目录');
    }
    const part = await request.file();
    if (!part) throw new LiveError('LIVE_MEDIA_INVALID', 400, '请选择要上传的文件');
    const mime = part.mimetype.split(';')[0].trim().toLowerCase() as keyof typeof allowedLocalMedia;
    if (!(mime in allowedLocalMedia) || part.filename.includes('/') || part.filename.includes('\\') || basename(part.filename) !== part.filename) {
      await drainPart(part);
      throw new LiveError('LIVE_MEDIA_INVALID', 400, '仅支持 MP4 视频或 JPG/PNG/WebP/GIF 图片');
    }
    const meta = allowedLocalMedia[mime];
    const maxBytes = meta.kind === 'video' ? MAX_LOCAL_VIDEO_BYTES : MAX_LOCAL_IMAGE_BYTES;
    const mediaId = randomUUID();
    const storageKey = `${mediaId}${meta.ext}`;
    await mkdir(liveUploadDir, { recursive: true });
    const target = join(liveUploadDir, storageKey);
    let size = 0;
    let firstBytes = Buffer.alloc(0);
    const limiter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > maxBytes) {
          cb(new LiveError('LIVE_MEDIA_TOO_LARGE', 413, '上传文件超过大小限制'));
          return;
        }
        if (firstBytes.length < 12) {
          firstBytes = Buffer.concat([firstBytes, chunk]).subarray(0, 12);
        }
        cb(null, chunk);
      },
    });
    try {
      await pipeline(part.file, limiter, createWriteStream(target, { flags: 'wx', mode: 0o640 }));
      if (part.file.truncated || !hasValidMagic(mime, firstBytes)) {
        throw new LiveError('LIVE_MEDIA_INVALID', 400, '文件内容与格式不匹配');
      }
      const asset = await repo.createMediaAsset({
        id: mediaId,
        kind: meta.kind,
        storageProvider: 'local',
        ossKey: null,
        storageKey,
        publicUrl: `/v1/private-content/live/media/${mediaId}`,
        mimeType: mime,
        sizeBytes: size,
        durationSeconds: null,
      });
      return reply.status(201).send({
        media_id: asset.id,
        media_url: asset.publicUrl,
        kind: asset.kind,
        size_bytes: asset.sizeBytes,
      });
    } catch (error) {
      await rm(target, { force: true });
      throw error;
    }
  });

  // ── 专栏管理（超管专属）──
  app.get('/v1/private-content/live/admin/columns', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const columns = await repo.listColumns(true);
    return {
      columns: columns.map((c) => ({
        id: c.id,
        title: c.title,
        description: c.description,
        cover_url: c.coverUrl,
        sort_order: c.sortOrder,
        status: c.status,
        created_at: c.createdAt,
        updated_at: c.updatedAt,
      })),
    };
  });

  app.post('/v1/private-content/live/admin/columns', async (request, reply) => {
    const actor = await requireLiveSuperActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const body = parseBody(columnCreateBody, request.body);
    const created = await repo.createColumn({
      title: body.title,
      description: body.description,
      coverUrl: body.cover_url ?? null,
      sortOrder: body.sort_order,
      status: body.status,
    });
    return reply.status(201).send({
      column: {
        id: created.id,
        title: created.title,
        description: created.description,
        cover_url: created.coverUrl,
        sort_order: created.sortOrder,
        status: created.status,
        created_at: created.createdAt,
        updated_at: created.updatedAt,
      },
    });
  });

  app.put('/v1/private-content/live/admin/columns/:columnId', async (request, reply) => {
    const actor = await requireLiveSuperActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const columnId = String((request.params as { columnId?: string }).columnId ?? '');
    const body = parseBody(columnUpdateBody, request.body);
    const updated = await repo.updateColumn(columnId, {
      title: body.title,
      description: body.description,
      coverUrl: body.cover_url,
      sortOrder: body.sort_order,
      status: body.status,
    });
    if (!updated) throw new LiveError('LIVE_NOT_FOUND', 404, '专栏不存在');
    return {
      column: {
        id: updated.id,
        title: updated.title,
        description: updated.description,
        cover_url: updated.coverUrl,
        sort_order: updated.sortOrder,
        status: updated.status,
        created_at: updated.createdAt,
        updated_at: updated.updatedAt,
      },
    };
  });

  app.delete('/v1/private-content/live/admin/columns/:columnId', async (request, reply) => {
    const actor = await requireLiveSuperActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const columnId = String((request.params as { columnId?: string }).columnId ?? '');
    const ok = await repo.deleteColumn(columnId);
    if (!ok) throw new LiveError('LIVE_NOT_FOUND', 404, '专栏不存在');
    return { ok: true };
  });

  // ── 场次管理（列表供控场台共用，增改删仅超管）──
  app.get('/v1/private-content/live/admin/rooms', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    await reconcileLiveRooms(false);
    const currentNow = now();
    const rooms = await repo.listRooms(true);
    return {
      rooms: rooms.map((room) =>
        serializeRoomForAdmin(room, hub.getRealOnlineCount(room.id), currentNow, streamConfig, hub.getActiveBroadcaster(room.id, currentNow.getTime())),
      ),
    };
  });

  app.post('/v1/private-content/live/admin/rooms', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const body = parseBody(roomCreateBody, request.body);
    const scheduledDate = parseIsoDate(body.scheduled_start_at);
    const roomCode = body.room_code || generateRoomCode();
    const streamName = body.stream_mode === 'rtmp'
      ? (body.stream_name || generateStreamName(roomCode))
      : (body.stream_name ?? null);
    const created = await repo.createRoom({
      roomCode,
      columnId: body.column_id ?? null,
      title: body.title,
      speakerName: body.speaker_name,
      description: body.description,
      coverUrl: body.cover_url ?? null,
      layoutMode: body.layout_mode,
      streamMode: body.stream_mode,
      streamAppName: body.stream_app_name || streamConfig.defaultAppName,
      streamName,
      pushStatus: body.stream_mode === 'rtmp' && body.status === 'live' ? 'pushing' : 'idle',
      customFlvUrl: body.custom_flv_url ?? null,
      customHlsUrl: body.custom_hls_url ?? null,
      autoRecordReplay: body.auto_record_replay,
      pushDelaySeconds: body.push_delay_seconds,
      visibilityMode: body.visibility_mode,
      allowedCompanyIds: body.allowed_company_ids,
      status: body.status,
      scheduledStartAt: scheduledDate,
      replayEnabled: body.replay_enabled,
      videoSourceType: body.video_source_type,
      videoUrl: body.video_url,
      videoAssetId: body.video_asset_id ?? null,
      videoOssKey: body.video_oss_key ?? null,
      videoDurationSeconds: body.video_duration_seconds,
      onlineMultiplier: body.online_multiplier,
      onlineBase: body.online_base,
      showOnlineCount: body.show_online_count,
      likeMultiplier: body.like_multiplier,
      likeBase: body.like_base,
      showLikeCount: body.show_like_count,
      globalMute: body.global_mute,
      announcement: body.announcement,
      danmakuConfig: parseDanmakuConfig(body.danmaku_config ?? DEFAULT_DANMAKU_CONFIG),
      aiWarmupEnabled: body.stream_mode === 'rtmp' ? body.ai_warmup_enabled : false,
      aiWarmupFrequency: body.ai_warmup_frequency,
      aiWarmupYieldActive: body.ai_warmup_yield_active,
      sortOrder: body.sort_order,
    });
    return reply.status(201).send({
      room: serializeRoomForAdmin(created, 0, now(), streamConfig),
    });
  });

  app.put('/v1/private-content/live/admin/rooms/:roomId', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const body = parseBody(roomUpdateBody, request.body);
    const existing = await repo.findRoomById(roomId);
    if (!existing) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const nextStreamMode = body.stream_mode ?? existing.streamMode;
    const nextRoomCode = body.room_code ?? existing.roomCode;
    const nextStreamName = body.stream_name !== undefined
      ? body.stream_name
      : (nextStreamMode === 'rtmp' && !existing.streamName ? generateStreamName(nextRoomCode) : existing.streamName);
    const updated = await repo.updateRoom(roomId, {
      roomCode: body.room_code,
      columnId: body.column_id,
      title: body.title,
      speakerName: body.speaker_name,
      description: body.description,
      coverUrl: body.cover_url,
      layoutMode: body.layout_mode,
      streamMode: body.stream_mode,
      streamAppName: body.stream_app_name,
      streamName: nextStreamName,
      customFlvUrl: body.custom_flv_url,
      customHlsUrl: body.custom_hls_url,
      autoRecordReplay: body.auto_record_replay,
      pushDelaySeconds: body.push_delay_seconds,
      visibilityMode: body.visibility_mode,
      allowedCompanyIds: body.allowed_company_ids,
      status: body.status,
      scheduledStartAt: body.scheduled_start_at ? parseIsoDate(body.scheduled_start_at) : undefined,
      replayEnabled: body.replay_enabled,
      videoSourceType: body.video_source_type,
      videoUrl: body.video_url,
      videoAssetId: body.video_asset_id,
      videoOssKey: body.video_oss_key,
      videoDurationSeconds: body.video_duration_seconds,
      onlineMultiplier: body.online_multiplier,
      onlineBase: body.online_base,
      showOnlineCount: body.show_online_count,
      likeMultiplier: body.like_multiplier,
      likeBase: body.like_base,
      showLikeCount: body.show_like_count,
      globalMute: body.global_mute,
      announcement: body.announcement,
      danmakuConfig: body.danmaku_config ? parseDanmakuConfig(body.danmaku_config) : undefined,
      aiWarmupEnabled: nextStreamMode === 'rtmp' ? body.ai_warmup_enabled : false,
      aiWarmupFrequency: body.ai_warmup_frequency,
      aiWarmupYieldActive: body.ai_warmup_yield_active,
      sortOrder: body.sort_order,
    });
    if (!updated) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    if (updated.aiWarmupEnabled === false) {
      asrManager.closeRoom(updated.id);
    } else if (body.ai_warmup_enabled === true || body.ai_warmup_frequency !== undefined) {
      asrManager.resetSchedule(updated.id);
    }
    await broadcastRoomState(updated);
    return {
      room: serializeRoomForAdmin(updated, hub.getRealOnlineCount(updated.id), now(), streamConfig),
    };
  });

  app.delete('/v1/private-content/live/admin/rooms/:roomId', async (request, reply) => {
    const actor = await requireLiveSuperActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const ok = await repo.deleteRoom(roomId);
    if (!ok) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    return { ok: true };
  });

  // ── 暖场时间轴脚本（超管与场控均可配置）──
  app.get('/v1/private-content/live/admin/rooms/:roomId/warmup-scripts', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const scripts = await repo.listWarmupScripts(roomId);
    return {
      scripts: scripts.map((s) => ({
        id: s.id,
        room_id: s.roomId,
        trigger_second: s.triggerSecond,
        nickname: s.nickname,
        content: s.content,
        triggered_at: s.triggeredAt,
      })),
      nickname_pool: WARMUP_NICKNAME_POOL,
    };
  });

  app.put('/v1/private-content/live/admin/rooms/:roomId/warmup-scripts', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const body = parseBody(warmupReplaceBody, request.body);
    const saved = await repo.replaceWarmupScripts(
      roomId,
      body.scripts.map((s) => ({
        triggerSecond: s.trigger_second,
        nickname: s.nickname?.trim() || pickRandomWarmupNickname(),
        content: s.content,
      })),
    );
    return {
      scripts: saved.map((s) => ({
        id: s.id,
        room_id: s.roomId,
        trigger_second: s.triggerSecond,
        nickname: s.nickname,
        content: s.content,
        triggered_at: s.triggeredAt,
      })),
    };
  });

  app.delete('/v1/private-content/live/admin/rooms/:roomId/warmup-scripts/:scriptId', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const { roomId, scriptId } = request.params as { roomId?: string; scriptId?: string };
    const ok = await repo.deleteWarmupScript(String(roomId ?? ''), String(scriptId ?? ''));
    if (!ok) throw new LiveError('LIVE_NOT_FOUND', 404, '暖场脚本不存在');
    return { ok: true };
  });

  // ── 已知客户企业列表（配置场次可见范围）──
  app.get('/v1/private-content/live/admin/companies', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const companies = await repo.listKnownCompanies();
    const ownCompanyIds = new Set(
      (dependencies.superAccountConfig?.companyIds ?? []).map((id) => id.trim()).filter(Boolean),
    );
    return {
      companies: companies
        .filter((c) => !ownCompanyIds.has(c.companyId.trim()))
        .map((c) => ({
          company_id: c.companyId,
          company_name: c.companyName,
          alias_name: c.aliasName ?? '',
        })),
    };
  });

  // ── 场控/助教账号管理（超管专属）──
  app.get('/v1/private-content/live/admin/company-accounts', async (request, reply) => {
    const actor = await requireLiveSuperActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const [accounts, operators] = await Promise.all([
      repo.listCompanyAccounts(dependencies.superAccountConfig?.companyIds),
      repo.listOperators(),
    ]);
    const opUsernames = new Set(operators.map((o) => o.username.trim().toLowerCase()));
    const superConfig = dependencies.superAccountConfig;
    return {
      accounts: accounts.map((acc) => {
        const isSuper = Boolean(
          superConfig &&
          isSuperViewerSession(
            {
              username: acc.username,
              companyId: acc.companyId,
              accountType: acc.accountType,
            },
            superConfig,
          ),
        );
        return {
          account_id: acc.accountId,
          username: acc.username,
          display_name: acc.displayName,
          company_id: acc.companyId,
          company_name: acc.companyName,
          account_type: acc.accountType,
          is_super: isSuper,
          already_operator: opUsernames.has(acc.username.trim().toLowerCase()),
        };
      }),
    };
  });

  app.get('/v1/private-content/live/admin/operators', async (request, reply) => {
    const actor = await requireLiveSuperActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const operators = await repo.listOperators();
    return {
      operators: operators.map((o) => ({
        id: o.id,
        username: o.username,
        display_name: o.displayName,
        badge_label: o.badgeLabel,
        active: o.active,
        created_at: o.createdAt,
        updated_at: o.updatedAt,
      })),
    };
  });

  app.post('/v1/private-content/live/admin/operators', async (request, reply) => {
    const actor = await requireLiveSuperActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const body = parseBody(operatorCreateBody, request.body);
    const passwordScrypt = body.password ? await hashLivePassword(body.password) : '';
    const created = await repo.createOperator({
      username: body.username,
      displayName: body.display_name,
      badgeLabel: body.badge_label,
      passwordScrypt,
    });
    return reply.status(201).send({
      operator: {
        id: created.id,
        username: created.username,
        display_name: created.displayName,
        badge_label: created.badgeLabel,
        active: created.active,
        created_at: created.createdAt,
        updated_at: created.updatedAt,
      },
    });
  });

  app.put('/v1/private-content/live/admin/operators/:operatorId', async (request, reply) => {
    const actor = await requireLiveSuperActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const operatorId = String((request.params as { operatorId?: string }).operatorId ?? '');
    const body = parseBody(operatorUpdateBody, request.body);
    const passwordScrypt = body.password ? await hashLivePassword(body.password) : undefined;
    const updated = await repo.updateOperator(operatorId, {
      displayName: body.display_name,
      badgeLabel: body.badge_label,
      passwordScrypt,
      active: body.active,
    });
    if (!updated) throw new LiveError('LIVE_NOT_FOUND', 404, '场控账号不存在');
    return {
      operator: {
        id: updated.id,
        username: updated.username,
        display_name: updated.displayName,
        badge_label: updated.badgeLabel,
        active: updated.active,
        created_at: updated.createdAt,
        updated_at: updated.updatedAt,
      },
    };
  });

  app.delete('/v1/private-content/live/admin/operators/:operatorId', async (request, reply) => {
    const actor = await requireLiveSuperActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const operatorId = String((request.params as { operatorId?: string }).operatorId ?? '');
    const ok = await repo.deleteOperator(operatorId);
    if (!ok) throw new LiveError('LIVE_NOT_FOUND', 404, '场控账号不存在');
    return { ok: true };
  });

  // ═══════════════════════════════ 7. 实时控场台（超管 + 场控/助教均可） ═══════════════════════════════

  app.get('/v1/private-content/live/admin/rooms/:roomId/console', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    await flushDueWarmups(room);
    const currentNow = now();
    const realOnline = hub.getRealOnlineCount(room.id);
    const [messages, activeBans, warmups, roomWords, msgCounts] = await Promise.all([
      repo.listMessagesForConsole(room.id, 300),
      repo.listBans({ roomId: room.id, activeOnly: true }),
      repo.listWarmupScripts(room.id),
      repo.listSensitiveWords('room', room.id),
      repo.countRoomMessages(room.id),
    ]);
    return {
      actor: {
        role: actor.role,
        display_name: actor.displayName,
        badge_label: actor.badgeLabel,
      },
      room: serializeRoomForAdmin(room, realOnline, currentNow, streamConfig),
      messages: messages.map(serializeConsoleMessage),
      active_bans: activeBans.map((b) => ({
        id: b.id,
        scope: b.scope,
        room_id: b.roomId,
        viewer_user_id: b.viewerUserId,
        viewer_username: b.viewerUsername,
        viewer_display_name: b.viewerDisplayName,
        ban_type: b.banType,
        hide_history: b.hideHistory,
        reason: b.reason,
        created_at: b.createdAt,
      })),
      warmup_scripts: warmups.map((s) => ({
        id: s.id,
        trigger_second: s.triggerSecond,
        nickname: s.nickname,
        content: s.content,
        triggered_at: s.triggeredAt,
      })),
      room_words: roomWords.map((w) => ({ id: w.id, word: w.word, created_at: w.createdAt })),
      message_counts: msgCounts,
      nickname_pool: WARMUP_NICKNAME_POOL,
      studio_active: hub.hasActiveStudio(room.id),
      relay_active: hub.getRelayInfo(room.id).active,
    };
  });

  app.get('/v1/private-content/live/admin/rooms/:roomId/console/stream', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');

    writeSseHeaders(request, reply, dependencies.customerWebOrigins);

    const clientId = randomUUID();
    const client = {
      id: clientId,
      roomId: room.id,
      kind: 'console' as const,
      viewerUserId: null,
      res: reply.raw,
    };
    hub.addClient(client);
    hub.sendToClient(client, 'connected', {
      room_id: room.id,
      server_now: now().getTime(),
      real_online_count: hub.getRealOnlineCount(room.id),
      studio_active: hub.hasActiveStudio(room.id),
      relay_active: hub.getRelayInfo(room.id).active,
    });

    request.raw.on('close', () => {
      hub.removeClient(room.id, clientId);
    });
  });

  // 实时控场台专用画面监看 HTTP 中继流（仅校验控场权限，不计入观众在线人数与观看时长）
  app.get('/v1/private-content/live/admin/rooms/:roomId/live.webm', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const relayInfo = hub.getRelayInfo(room.id);
    if (!relayInfo.active) {
      return reply.status(404).send({ error: { code: 'LIVE_NOT_FOUND', message: '实时中继流尚未就绪' } });
    }

    const origin = request.headers.origin;
    const headers: Record<string, string> = {
      'Content-Type': relayInfo.mimeType,
      'X-Live-Mime': relayInfo.mimeType,
      'Cache-Control': 'no-store, no-cache',
      'X-Accel-Buffering': 'no',
    };
    if (typeof origin === 'string' && origin) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Credentials'] = 'true';
      headers['Access-Control-Expose-Headers'] = 'X-Live-Mime';
    }
    reply.hijack();
    reply.raw.writeHead(200, headers);

    const subId = randomUUID();
    const ok = hub.subscribeRelay(room.id, subId, reply.raw);
    if (!ok) {
      try { reply.raw.end(); } catch { /* ignore */ }
      return;
    }
    request.raw.on('close', () => {
      hub.unsubscribeRelay(room.id, subId);
    });
  });

  app.post('/v1/private-content/live/admin/rooms/:roomId/status', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const body = parseBody(roomStatusBody, request.body);
    const currentNow = now();

    let updated: LiveRoom | null = null;
    if (body.action === 'start_live') {
      await repo.resetWarmupTriggers(room.id);
      updated = await repo.updateRoom(room.id, {
        status: 'live',
        actualStartedAt: currentNow,
        endedAt: null,
        ...(room.streamMode === 'rtmp' ? { pushStatus: 'pushing', lastPushAt: currentNow } : {}),
      });
    } else if (body.action === 'end_live') {
      updated = await repo.updateRoom(room.id, {
        status: 'ended',
        endedAt: currentNow,
        replayEnabled: body.replay_enabled !== undefined ? body.replay_enabled : room.replayEnabled,
        ...(room.streamMode === 'rtmp' ? { pushStatus: 'ended', lastPushDoneAt: currentNow } : {}),
      });
    } else if (body.action === 'toggle_replay') {
      updated = await repo.updateRoom(room.id, {
        replayEnabled: body.replay_enabled !== undefined ? body.replay_enabled : !room.replayEnabled,
      });
    } else if (body.action === 'reset_scheduled') {
      await repo.resetWarmupTriggers(room.id);
      updated = await repo.updateRoom(room.id, {
        status: 'scheduled',
        actualStartedAt: null,
        endedAt: null,
        ...(room.streamMode === 'rtmp' ? { pushStatus: 'idle' } : {}),
      });
    }
    if (!updated) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    await broadcastRoomState(updated);
    return { room: serializeRoomForAdmin(updated, hub.getRealOnlineCount(updated.id), currentNow, streamConfig) };
  });

  app.post('/v1/private-content/live/admin/rooms/:roomId/control', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const body = parseBody(roomControlBody, request.body);
    const updated = await repo.updateRoom(roomId, {
      announcement: body.announcement,
      globalMute: body.global_mute,
      onlineMultiplier: body.online_multiplier,
      onlineBase: body.online_base,
      showOnlineCount: body.show_online_count,
      likeMultiplier: body.like_multiplier,
      likeBase: body.like_base,
      showLikeCount: body.show_like_count,
      danmakuConfig: body.danmaku_config ? parseDanmakuConfig(body.danmaku_config) : undefined,
    });
    if (!updated) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    await broadcastRoomState(updated);
    return { room: serializeRoomForAdmin(updated, hub.getRealOnlineCount(updated.id), now(), streamConfig) };
  });

  app.post('/v1/private-content/live/admin/rooms/:roomId/messages', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const body = parseBody(consoleMessageBody, request.body);

    const isWarmup = body.mode === 'warmup';
    const badge = isWarmup ? null : (body.badge_label ?? actor.badgeLabel);
    const senderName = isWarmup
      ? (body.nickname?.trim() || pickRandomWarmupNickname())
      : (body.nickname?.trim() || actor.displayName);

    const msg = await repo.createMessage({
      roomId: room.id,
      msgType: isWarmup ? 'warmup' : (badge === '主持人' ? 'host' : 'assistant'),
      senderUserId: null,
      senderUsername: isWarmup ? null : actor.username,
      senderName,
      senderBadge: badge,
      senderAvatarUrl: body.sender_avatar_url ?? null,
      content: body.content,
      status: 'visible',
      matchedWords: [],
      now: now(),
    });
    hub.broadcastPublic(room.id, 'message', serializePublicMessage(msg));
    return reply.status(201).send({ message: serializeConsoleMessage(msg) });
  });

  app.post('/v1/private-content/live/admin/rooms/:roomId/pin', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const body = parseBody(pinBody, request.body);
    if (body.message_id) {
      const target = await repo.findMessageById(room.id, body.message_id);
      if (!target || target.status !== 'visible') {
        throw new LiveError('LIVE_NOT_FOUND', 404, '要置顶的消息不存在或不可见');
      }
    }
    const updated = await repo.updateRoom(room.id, { pinnedMessageId: body.message_id });
    if (!updated) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    await broadcastRoomState(updated);
    return { pinned_message_id: updated.pinnedMessageId };
  });

  // 控场台：一键「误判放行」自见屏蔽消息（恢复为公屏可见并实时广播）
  app.post('/v1/private-content/live/admin/rooms/:roomId/messages/:messageId/approve', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const { roomId, messageId } = request.params as { roomId?: string; messageId?: string };
    const safeRoomId = String(roomId ?? '');
    const safeMessageId = String(messageId ?? '');
    const approved = await repo.approveMessage(safeRoomId, safeMessageId);
    if (!approved) throw new LiveError('LIVE_NOT_FOUND', 404, '未找到待放行的屏蔽评论');
    hub.broadcastPublic(safeRoomId, 'message', serializePublicMessage(approved));
    hub.broadcastConsoleOnly(safeRoomId, 'message_approved', { message: serializeConsoleMessage(approved) });
    return { ok: true, message: serializeConsoleMessage(approved) };
  });

  // 控场台：AI 实时暖场双开关控制（开启/关闭、频率、观众活跃自动退让）
  app.post('/v1/private-content/live/admin/rooms/:roomId/ai-warmup/control', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const body = parseBody(aiWarmupControlBody, request.body);
    const updated = await repo.updateRoom(room.id, {
      aiWarmupEnabled: body.ai_warmup_enabled,
      aiWarmupFrequency: body.ai_warmup_frequency,
      aiWarmupYieldActive: body.ai_warmup_yield_active,
    });
    if (!updated) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    if (body.ai_warmup_enabled === false) {
      asrManager.closeRoom(room.id);
    } else if (body.ai_warmup_enabled === true || body.ai_warmup_frequency !== undefined) {
      asrManager.resetSchedule(room.id);
    }
    await broadcastRoomState(updated);
    return {
      room: serializeRoomForAdmin(updated, hub.getRealOnlineCount(updated.id), now(), streamConfig),
      ai_status: asrManager.getRoomStatus(updated.id, now().getTime()),
      ai_available: aiService.enabled,
    };
  });

  app.get('/v1/private-content/live/admin/rooms/:roomId/ai-warmup/status', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    return {
      ai_available: aiService.enabled,
      ai_warmup_enabled: room.aiWarmupEnabled,
      ai_warmup_frequency: room.aiWarmupFrequency,
      ai_warmup_yield_active: room.aiWarmupYieldActive,
      warmup_model: aiService.warmupModel,
      ...asrManager.getRoomStatus(room.id, now().getTime()),
    };
  });

  // 控场台：立即试发一条 AI 结合口播的暖场评论
  app.post('/v1/private-content/live/admin/rooms/:roomId/ai-warmup/trigger-now', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    if (!aiService.enabled) {
      throw new LiveError('LIVE_INVALID_REQUEST', 400, '服务端未配置 DASHSCOPE_API_KEY，无法使用 AI 暖场');
    }
    const recentMsgs = await repo.listMessagesForConsole(room.id, 12);
    const transcript = asrManager.getTranscriptWindow(room.id, now().getTime());
    const draft = await aiService.generateRealtimeWarmup({
      roomTitle: room.title,
      roomDescription: room.description,
      speakerName: room.speakerName,
      transcriptWindow: transcript,
      recentMessages: recentMsgs.map((m) => m.content),
    });
    if (!draft?.content) {
      throw new LiveError('LIVE_INVALID_REQUEST', 400, 'AI 暂时未能生成合适评论，请稍后再试');
    }
    const msg = await repo.createMessage({
      roomId: room.id,
      msgType: 'warmup',
      senderUserId: null,
      senderUsername: null,
      senderName: draft.nickname,
      senderBadge: null,
      senderAvatarUrl: draft.avatarUrl,
      content: draft.content,
      status: 'visible',
      matchedWords: [],
      now: now(),
    });
    hub.broadcastPublic(room.id, 'message', serializePublicMessage(msg));
    return reply.status(201).send({ message: serializeConsoleMessage(msg) });
  });

  // 录播模拟：AI 根据视频语音内容一键生成时间轴暖场脚本（新建或编辑场次均可调用）
  app.post('/v1/private-content/live/admin/ai-warmup/generate-scripts', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    if (!aiService.enabled) {
      throw new LiveError('LIVE_INVALID_REQUEST', 400, '服务端未配置 DASHSCOPE_API_KEY，无法使用 AI 生成脚本');
    }
    const body = parseBody(aiGenerateScriptsBody, request.body);
    let publicVideoUrl = body.video_url.trim();
    let ossKey = body.video_oss_key?.trim() || null;

    if (!ossKey && body.video_asset_id) {
      const asset = await repo.findMediaAssetById(body.video_asset_id);
      if (asset?.storageProvider === 'oss' && asset.ossKey) {
        ossKey = asset.ossKey;
      }
    }
    if (ossKey && dependencies.ossProvider) {
      const runtime = await dependencies.ossProvider();
      if (runtime.client) {
        publicVideoUrl = runtime.client.playbackUrl(ossKey);
      }
    }
    if (!/^https?:\/\//i.test(publicVideoUrl)) {
      throw new LiveError(
        'LIVE_INVALID_REQUEST',
        400,
        '请先上传视频至云端 OSS 或填入公网可访问的 HTTPS 视频链接后再生成',
      );
    }

    try {
      const result = await aiService.generateRecordedWarmupScripts({
        roomTitle: body.title,
        roomDescription: body.description,
        speakerName: body.speaker_name,
        videoPublicUrl: publicVideoUrl,
        durationSeconds: body.video_duration_seconds,
        targetCount: body.target_count,
      });
      return {
        scripts: result.scripts,
        transcript_excerpt: result.transcriptExcerpt,
        model: aiService.scriptModel,
      };
    } catch (err) {
      throw new LiveError(
        'LIVE_INVALID_REQUEST',
        400,
        err instanceof Error ? err.message : 'AI 生成暖场脚本失败',
      );
    }
  });

  app.delete('/v1/private-content/live/admin/rooms/:roomId/messages/:messageId', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const { roomId, messageId } = request.params as { roomId?: string; messageId?: string };
    const safeRoomId = String(roomId ?? '');
    const safeMessageId = String(messageId ?? '');
    const deleted = await repo.softDeleteMessage(safeRoomId, safeMessageId);
    if (!deleted) throw new LiveError('LIVE_NOT_FOUND', 404, '评论不存在或已删除');
    const room = await repo.findRoomById(safeRoomId);
    if (room && room.pinnedMessageId === safeMessageId) {
      const updated = await repo.updateRoom(safeRoomId, { pinnedMessageId: null });
      if (updated) await broadcastRoomState(updated);
    }
    hub.broadcastPublic(safeRoomId, 'message_deleted', { message_id: safeMessageId });
    return { ok: true };
  });

  // ── 敏感词库（全局仅超管，单场超管与场控均可）──
  app.get('/v1/private-content/live/admin/words', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const query = request.query as { scope?: string; room_id?: string };
    const scope = query.scope === 'global' || query.scope === 'room' ? query.scope : undefined;
    if (actor.role === 'operator' && scope !== 'room') {
      throw new LiveError('LIVE_FORBIDDEN', 403, '场控/助教仅可查看单场敏感词');
    }
    const words = await repo.listSensitiveWords(scope, query.room_id ?? null);
    const settings = await repo.getSiteSettings();
    return {
      builtin_words_enabled: settings.builtinWordsEnabled,
      builtin_words: BUILTIN_SENSITIVE_WORDS,
      ai_moderation_enabled: settings.aiModerationEnabled,
      ai_moderation_level: settings.aiModerationLevel,
      ai_moderation_rules: settings.aiModerationRules,
      ai_available: aiService.enabled,
      ai_moderation_model: aiService.moderationModel,
      words: words.map((w) => ({
        id: w.id,
        scope: w.scope,
        room_id: w.roomId,
        word: w.word,
        created_by: w.createdBy,
        created_at: w.createdAt,
      })),
    };
  });

  app.post('/v1/private-content/live/admin/words', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const body = parseBody(wordsAddBody, request.body);
    if (body.scope === 'global' && actor.role !== 'super') {
      throw new LiveError('LIVE_FORBIDDEN', 403, '仅平台超管可维护全局敏感词库');
    }
    if (body.scope === 'room' && !body.room_id) {
      throw new LiveError('LIVE_INVALID_REQUEST', 400, '单场敏感词必须指定房间');
    }
    const created = await repo.addSensitiveWords({
      scope: body.scope,
      roomId: body.scope === 'room' ? (body.room_id ?? null) : null,
      words: body.words,
      createdBy: actor.username,
    });
    return reply.status(201).send({
      words: created.map((w) => ({
        id: w.id,
        scope: w.scope,
        room_id: w.roomId,
        word: w.word,
        created_at: w.createdAt,
      })),
    });
  });

  app.delete('/v1/private-content/live/admin/words/:wordId', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const wordId = String((request.params as { wordId?: string }).wordId ?? '');
    if (actor.role === 'operator') {
      const globals = await repo.listSensitiveWords('global');
      if (globals.some((w) => w.id === wordId)) {
        throw new LiveError('LIVE_FORBIDDEN', 403, '仅平台超管可删除全局敏感词');
      }
    }
    const ok = await repo.deleteSensitiveWord(wordId);
    if (!ok) throw new LiveError('LIVE_NOT_FOUND', 404, '敏感词不存在');
    return { ok: true };
  });

  // ── 禁言 / 踢出拉黑（全局仅超管，本场超管与场控均可，支持实时 SSE 踢下线 + 默认隐藏历史评论）──
  app.get('/v1/private-content/live/admin/bans', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const query = request.query as { scope?: string; room_id?: string; active_only?: string };
    const scope = query.scope === 'global' || query.scope === 'room' ? query.scope : undefined;
    if (actor.role === 'operator' && !query.room_id) {
      throw new LiveError('LIVE_FORBIDDEN', 403, '场控/助教仅可查看指定场次的禁言与拉黑列表');
    }
    const bans = await repo.listBans({
      scope,
      roomId: query.room_id ?? null,
      activeOnly: query.active_only === 'true' || query.active_only === '1',
    });
    return {
      bans: bans.map((b) => ({
        id: b.id,
        scope: b.scope,
        room_id: b.roomId,
        viewer_user_id: b.viewerUserId,
        viewer_username: b.viewerUsername,
        viewer_display_name: b.viewerDisplayName,
        ban_type: b.banType,
        hide_history: b.hideHistory,
        reason: b.reason,
        created_by: b.createdBy,
        created_at: b.createdAt,
        lifted_at: b.liftedAt,
      })),
    };
  });

  app.post('/v1/private-content/live/admin/bans', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const body = parseBody(banCreateBody, request.body);
    if (body.scope === 'global' && actor.role !== 'super') {
      throw new LiveError('LIVE_FORBIDDEN', 403, '仅平台超管可设置全局禁言或全站拉黑');
    }
    if (body.scope === 'room' && !body.room_id) {
      throw new LiveError('LIVE_INVALID_REQUEST', 400, '本场禁言/拉黑必须指定场次');
    }
    const ban = await repo.createBan({
      scope: body.scope,
      roomId: body.scope === 'room' ? (body.room_id ?? null) : null,
      viewerUserId: body.viewer_user_id,
      viewerUsername: body.viewer_username,
      viewerDisplayName: body.viewer_display_name,
      banType: body.ban_type,
      hideHistory: body.hide_history,
      reason: body.reason,
      createdBy: actor.username,
      now: now(),
    });

    let hiddenMessageIds: string[] = [];
    if (body.hide_history && body.room_id) {
      hiddenMessageIds = await repo.hideViewerMessagesInRoom(body.room_id, body.viewer_user_id);
      if (hiddenMessageIds.length > 0) {
        hub.broadcastPublic(body.room_id, 'messages_hidden', {
          viewer_user_id: body.viewer_user_id,
          message_ids: hiddenMessageIds,
        });
        const room = await repo.findRoomById(body.room_id);
        if (room && room.pinnedMessageId && hiddenMessageIds.includes(room.pinnedMessageId)) {
          const updated = await repo.updateRoom(room.id, { pinnedMessageId: null });
          if (updated) await broadcastRoomState(updated);
        }
      }
    }

    let kickedConnections = 0;
    if (body.ban_type === 'kick') {
      kickedConnections = hub.kickViewer(
        body.viewer_user_id,
        body.scope === 'global' ? null : (body.room_id ?? null),
        body.reason || '您已被主持人移出直播间',
      );
      if (body.room_id) {
        const room = await repo.findRoomById(body.room_id);
        if (room) await broadcastRoomState(room);
      }
    } else if (body.ban_type === 'mute' && body.room_id) {
      // 通知该观众端即时锁定发言框
      hub.broadcastPublic(body.room_id, 'viewer_muted', {
        viewer_user_id: body.viewer_user_id,
        muted: true,
        reason: body.reason || '您已被禁言',
      });
    }

    return reply.status(201).send({
      ban: {
        id: ban.id,
        scope: ban.scope,
        room_id: ban.roomId,
        viewer_user_id: ban.viewerUserId,
        viewer_username: ban.viewerUsername,
        viewer_display_name: ban.viewerDisplayName,
        ban_type: ban.banType,
        hide_history: ban.hideHistory,
        reason: ban.reason,
        created_at: ban.createdAt,
      },
      hidden_message_count: hiddenMessageIds.length,
      kicked_connections: kickedConnections,
    });
  });

  app.post('/v1/private-content/live/admin/bans/:banId/lift', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const banId = String((request.params as { banId?: string }).banId ?? '');
    const existing = await repo.findBanById(banId);
    if (!existing) throw new LiveError('LIVE_NOT_FOUND', 404, '封禁记录不存在');
    if (existing.scope === 'global' && actor.role !== 'super') {
      throw new LiveError('LIVE_FORBIDDEN', 403, '仅平台超管可解除全局黑名单');
    }
    const lifted = await repo.liftBan(banId, now());
    if (existing.banType === 'mute' && existing.roomId) {
      hub.broadcastPublic(existing.roomId, 'viewer_muted', {
        viewer_user_id: existing.viewerUserId,
        muted: false,
        reason: '',
      });
    }
    return {
      ok: true,
      lifted_at: lifted?.liftedAt ?? null,
    };
  });

  // ── 观看统计与会后复盘报表（真实值 + 客户企业汇总 + 观众观看明细 + 真实互动记录）──
  app.get('/v1/private-content/live/admin/rooms/:roomId/stats', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');

    const [watchRecords, msgCounts, viewerMessages, knownCompanies] = await Promise.all([
      repo.listWatchRecords(room.id),
      repo.countRoomMessages(room.id),
      repo.listViewerMessagesForStats(room.id, 2000),
      repo.listKnownCompanies().catch(() => []),
    ]);

    const ownCompanyIds = (dependencies.superAccountConfig?.companyIds ?? [])
      .map((item) => item.trim())
      .filter(Boolean);
    const ownCompanySet = new Set(ownCompanyIds);

    const knownCompanyMap = new Map<string, { companyName: string; aliasName?: string }>();
    for (const item of knownCompanies) {
      knownCompanyMap.set(item.companyId.trim(), {
        companyName: item.companyName,
        aliasName: item.aliasName,
      });
    }

    const invitedCompanyIds = room.visibilityMode === 'companies'
      ? room.allowedCompanyIds.map((item) => item.trim()).filter((id) => id && !ownCompanySet.has(id))
      : [];
    const invitedCompanySet = new Set(invitedCompanyIds);

    // 统计每个观众发了多少条真实评论，并建立 viewerUserId -> 观看记录的映射以补全评论所属企业
    const msgCountByViewer = new Map<string, number>();
    const watchByViewerId = new Map<string, (typeof watchRecords)[number]>();
    for (const r of watchRecords) {
      watchByViewerId.set(r.viewerUserId, r);
    }
    const commentedViewerSet = new Set<string>();
    for (const msg of viewerMessages) {
      if (msg.senderUserId) {
        msgCountByViewer.set(msg.senderUserId, (msgCountByViewer.get(msg.senderUserId) ?? 0) + 1);
        commentedViewerSet.add(msg.senderUserId);
      }
    }

    // 聚合客户企业参会数据
    interface CompanyAgg {
      company_key: string;
      company_id: string | null;
      company_name: string;
      alias_name: string | null;
      is_own_company: boolean;
      is_invited: boolean;
      attended: boolean;
      viewer_count: number;
      total_enter_count: number;
      total_watch_seconds: number;
      max_watch_seconds: number;
      message_count: number;
      first_entered_at: string | null;
      last_heartbeat_at: string | null;
    }
    const companyMap = new Map<string, CompanyAgg>();

    const getOrCreateCompany = (
      key: string,
      init: {
        companyId: string | null;
        companyName: string;
        aliasName: string | null;
        isOwn: boolean;
        isInvited: boolean;
      },
    ): CompanyAgg => {
      const existing = companyMap.get(key);
      if (existing) return existing;
      const created: CompanyAgg = {
        company_key: key,
        company_id: init.companyId,
        company_name: init.companyName,
        alias_name: init.aliasName,
        is_own_company: init.isOwn,
        is_invited: init.isInvited,
        attended: false,
        viewer_count: 0,
        total_enter_count: 0,
        total_watch_seconds: 0,
        max_watch_seconds: 0,
        message_count: 0,
        first_entered_at: null,
        last_heartbeat_at: null,
      };
      companyMap.set(key, created);
      return created;
    };

    // 先预置受邀客户企业（未到会的也会显示在列表中，便于会后追踪缺席企业）
    for (const cid of invitedCompanyIds) {
      const known = knownCompanyMap.get(cid);
      getOrCreateCompany(`company:${cid}`, {
        companyId: cid,
        companyName: known?.companyName || `企业 ${cid}`,
        aliasName: known?.aliasName ?? null,
        isOwn: false,
        isInvited: true,
      });
    }

    const viewersPayload = watchRecords.map((r) => {
      const cid = r.companyId?.trim() || null;
      const isOwn = Boolean(r.accountType !== 'wechat' && cid && ownCompanySet.has(cid));
      const msgCount = msgCountByViewer.get(r.viewerUserId) ?? 0;

      const companyKey = r.accountType === 'wechat'
        ? 'wechat'
        : cid
          ? `company:${cid}`
          : r.companyName.trim()
            ? `name:${r.companyName.trim()}`
            : 'unknown';
      const known = cid ? knownCompanyMap.get(cid) : undefined;
      const displayCompanyName = r.accountType === 'wechat'
        ? '微信外部观众'
        : (known?.companyName || r.companyName || (cid ? `企业 ${cid}` : '未归属企业'));

      const agg = getOrCreateCompany(companyKey, {
        companyId: r.accountType === 'wechat' ? null : cid,
        companyName: displayCompanyName,
        aliasName: known?.aliasName ?? null,
        isOwn,
        isInvited: Boolean(cid && invitedCompanySet.has(cid)),
      });
      agg.attended = true;
      agg.viewer_count += 1;
      agg.total_enter_count += r.enterCount;
      agg.total_watch_seconds += r.totalWatchSeconds;
      if (r.totalWatchSeconds > agg.max_watch_seconds) {
        agg.max_watch_seconds = r.totalWatchSeconds;
      }
      agg.message_count += msgCount;
      if (!agg.first_entered_at || r.firstEnteredAt < agg.first_entered_at) {
        agg.first_entered_at = r.firstEnteredAt;
      }
      if (!agg.last_heartbeat_at || r.lastHeartbeatAt > agg.last_heartbeat_at) {
        agg.last_heartbeat_at = r.lastHeartbeatAt;
      }

      return {
        viewer_user_id: r.viewerUserId,
        username: r.username,
        display_name: r.displayName,
        company_id: r.companyId,
        company_name: r.companyName,
        account_type: r.accountType,
        is_own_company: isOwn,
        enter_count: r.enterCount,
        total_watch_seconds: r.totalWatchSeconds,
        message_count: msgCount,
        first_entered_at: r.firstEnteredAt,
        last_heartbeat_at: r.lastHeartbeatAt,
      };
    });

    const companiesPayload = [...companyMap.values()]
      .map((item) => ({
        ...item,
        avg_watch_seconds: item.viewer_count > 0 ? Math.round(item.total_watch_seconds / item.viewer_count) : 0,
      }))
      .sort((a, b) => {
        if (a.attended !== b.attended) return a.attended ? -1 : 1;
        if (a.total_watch_seconds !== b.total_watch_seconds) return b.total_watch_seconds - a.total_watch_seconds;
        return b.viewer_count - a.viewer_count;
      });

    const messagesPayload = viewerMessages.map((msg) => {
      const watch = msg.senderUserId ? watchByViewerId.get(msg.senderUserId) : undefined;
      const cid = watch?.companyId?.trim() || null;
      const isOwn = Boolean(watch && watch.accountType !== 'wechat' && cid && ownCompanySet.has(cid));
      const companyName = watch
        ? (watch.accountType === 'wechat' ? '微信外部观众' : (watch.companyName || (cid ? `企业 ${cid}` : '')))
        : '';
      return {
        id: msg.id,
        sender_user_id: msg.senderUserId,
        sender_username: msg.senderUsername,
        sender_name: msg.senderName,
        company_id: cid,
        company_name: companyName,
        account_type: watch?.accountType ?? null,
        is_own_company: isOwn,
        content: msg.content,
        status: msg.status,
        moderation_source: msg.moderationSource,
        moderation_reason: msg.moderationReason,
        created_at: msg.createdAt,
      };
    });

    const realOnline = hub.getRealOnlineCount(room.id);
    const totalWatchSeconds = watchRecords.reduce((sum, r) => sum + r.totalWatchSeconds, 0);
    const avgWatchSeconds = watchRecords.length > 0 ? Math.round(totalWatchSeconds / watchRecords.length) : 0;

    let durationSeconds = room.videoDurationSeconds || 0;
    if (room.actualStartedAt && room.endedAt) {
      const startMs = Date.parse(room.actualStartedAt);
      const endMs = Date.parse(room.endedAt);
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
        durationSeconds = Math.round((endMs - startMs) / 1000);
      }
    }

    const attendedCompanyCount = companiesPayload.filter((c) => c.attended && c.company_key !== 'wechat' && c.company_key !== 'unknown').length;
    const attendedInvitedCompanyCount = companiesPayload.filter((c) => c.is_invited && c.attended).length;

    return {
      summary: {
        room_id: room.id,
        room_code: room.roomCode,
        title: room.title,
        speaker_name: room.speakerName,
        stream_mode: room.streamMode,
        visibility_mode: room.visibilityMode,
        status: room.status,
        scheduled_start_at: room.scheduledStartAt,
        actual_started_at: room.actualStartedAt,
        ended_at: room.endedAt,
        duration_seconds: durationSeconds,
        real_online_now: realOnline,
        peak_real_online: Math.max(room.peakRealOnline, realOnline),
        total_enter_count: room.totalEnterCount,
        unique_viewers: watchRecords.length,
        real_like_count: room.realLikeCount,
        visible_message_count: msgCounts.visible,
        shadow_hidden_message_count: msgCounts.shadowHidden,
        viewer_message_count: viewerMessages.length,
        commented_viewer_count: commentedViewerSet.size,
        total_watch_seconds: totalWatchSeconds,
        avg_watch_seconds: avgWatchSeconds,
        company_count: attendedCompanyCount,
        invited_company_count: invitedCompanyIds.length,
        attended_invited_company_count: attendedInvitedCompanyCount,
        own_company_ids: ownCompanyIds,
      },
      companies: companiesPayload,
      viewers: viewersPayload,
      messages: messagesPayload,
    };
  });

  // ═══════════════════════════════ 8. 第二期：真人实时推流（OBS 鉴权、密钥重置、阿里云回调、本地模拟） ═══════════════════════════════

  app.get('/v1/private-content/live/admin/rooms/:roomId/stream-config', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    let room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    if (room.streamMode === 'rtmp' && !room.streamName) {
      room = (await repo.updateRoom(room.id, { streamName: generateStreamName(room.roomCode) })) ?? room;
    }
    const currentNow = now();
    const urls = room.streamName
      ? buildRoomStreamUrls(streamConfig, {
          appName: room.streamAppName,
          streamName: room.streamName,
          customFlvUrl: room.customFlvUrl,
          customHlsUrl: room.customHlsUrl,
          now: currentNow,
        })
      : null;
    const events = await repo.listStreamEvents(room.id, 20);
    return {
      stream_mode: room.streamMode,
      push_status: room.pushStatus,
      configured: streamConfig.configured,
      allow_simulate: Boolean(dependencies.allowDevAuth),
      auto_record_replay: room.autoRecordReplay,
      last_push_at: room.lastPushAt,
      last_push_done_at: room.lastPushDoneAt,
      credentials: urls
        ? {
            app_name: urls.appName,
            stream_name: urls.streamName,
            obs_server: urls.obsServer,
            obs_stream_key: urls.obsStreamKey,
            rtmp_push_url: urls.rtmpPushUrl,
            rts_push_url: urls.rtsPushUrl,
            whip_push_url: urls.whipPushUrl,
            flv_play_url: urls.flvPlayUrl,
            hls_play_url: urls.hlsPlayUrl,
            rts_play_url: urls.rtsPlayUrl,
            expires_at: urls.expiresAt,
          }
        : null,
      webhooks: {
        push_callback_path: '/v1/private-content/live/webhooks/aliyun/push',
        record_callback_path: '/v1/private-content/live/webhooks/aliyun/record',
      },
      events: events.map((e) => ({
        id: e.id,
        event_type: e.eventType,
        source: e.source,
        payload: e.payload,
        created_at: e.createdAt,
      })),
    };
  });

  app.post('/v1/private-content/live/admin/rooms/:roomId/stream-key/rotate', async (request, reply) => {
    const actor = await requireLiveSuperActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const nextName = generateStreamName(room.roomCode);
    const updated = await repo.updateRoom(room.id, {
      streamMode: 'rtmp',
      streamName: nextName,
    });
    if (!updated) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const currentNow = now();
    const urls = buildRoomStreamUrls(streamConfig, {
      appName: updated.streamAppName,
      streamName: nextName,
      customFlvUrl: updated.customFlvUrl,
      customHlsUrl: updated.customHlsUrl,
      now: currentNow,
    });
    await broadcastRoomState(updated);
    return {
      credentials: {
        app_name: urls.appName,
        stream_name: urls.streamName,
        obs_server: urls.obsServer,
        obs_stream_key: urls.obsStreamKey,
        rtmp_push_url: urls.rtmpPushUrl,
        flv_play_url: urls.flvPlayUrl,
        hls_play_url: urls.hlsPlayUrl,
        expires_at: urls.expiresAt,
      },
    };
  });

  async function handlePushCallback(
    request: FastifyRequest,
    reply: FastifyReply,
  ) {
    const query = (request.query ?? {}) as Record<string, string | undefined>;
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
    const sigOk = verifyAliyunWebhookSignature(streamConfig, {
      headerSecret: typeof request.headers['x-live-webhook-secret'] === 'string' ? request.headers['x-live-webhook-secret'] : undefined,
      timestamp: (typeof request.headers['ali-live-timestamp'] === 'string' ? request.headers['ali-live-timestamp'] : undefined) ?? query.t ?? (typeof body.t === 'string' ? body.t : undefined),
      signature: (typeof request.headers['ali-live-signature'] === 'string' ? request.headers['ali-live-signature'] : undefined) ?? query.sign ?? (typeof body.sign === 'string' ? body.sign : undefined),
      domain: query.domain ?? (typeof body.domain === 'string' ? body.domain : undefined),
      callbackHost: typeof request.headers.host === 'string' ? request.headers.host : request.hostname,
    });
    if (!sigOk) {
      return reply.status(403).send({ error: { code: 'LIVE_FORBIDDEN', message: '回调签名校验失败' } });
    }

    const action = String(query.action ?? body.action ?? '').trim().toLowerCase();
    const streamName = String(query.id ?? body.id ?? query.stream ?? body.stream ?? '').trim();
    if (!streamName || (action !== 'publish' && action !== 'publish_done')) {
      throw new LiveError('LIVE_INVALID_REQUEST', 400, '缺少有效的 action 或推流名 id');
    }
    const room = await repo.findRoomByStreamName(streamName);
    if (!room) {
      return { ok: true, ignored: true, reason: 'stream_not_bound' };
    }
    const currentNow = now();
    const endRoomOnDone = query.end_room === '1' || body.end_room === true || body.end_room === '1';

    let updated: LiveRoom | null = null;
    if (action === 'publish') {
      updated = await repo.updateRoom(room.id, {
        status: 'live',
        pushStatus: 'pushing',
        actualStartedAt: room.actualStartedAt ? new Date(room.actualStartedAt) : currentNow,
        endedAt: null,
        lastPushAt: currentNow,
      });
      await repo.recordStreamEvent({
        roomId: room.id,
        eventType: 'publish',
        source: 'aliyun_webhook',
        payload: { stream_name: streamName, app: query.app ?? body.app ?? room.streamAppName, ip: query.ip ?? body.ip ?? '' },
        now: currentNow,
      });
    } else {
      updated = await repo.updateRoom(room.id, {
        ...(endRoomOnDone ? { status: 'ended', endedAt: currentNow, pushStatus: 'ended' as const } : { pushStatus: 'interrupted' as const }),
        lastPushDoneAt: currentNow,
      });
      await repo.recordStreamEvent({
        roomId: room.id,
        eventType: 'publish_done',
        source: 'aliyun_webhook',
        payload: { stream_name: streamName, end_room: endRoomOnDone },
        now: currentNow,
      });
    }

    if (updated) await broadcastRoomState(updated);
    return { ok: true, room_id: room.id, action, push_status: updated?.pushStatus ?? room.pushStatus };
  }

  app.get('/v1/private-content/live/webhooks/aliyun/push', handlePushCallback);
  app.post('/v1/private-content/live/webhooks/aliyun/push', handlePushCallback);

  app.post('/v1/private-content/live/webhooks/aliyun/record', async (request, reply) => {
    const query = (request.query ?? {}) as Record<string, string | undefined>;
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
    const sigOk = verifyAliyunWebhookSignature(streamConfig, {
      headerSecret: typeof request.headers['x-live-webhook-secret'] === 'string' ? request.headers['x-live-webhook-secret'] : undefined,
      timestamp: (typeof request.headers['ali-live-timestamp'] === 'string' ? request.headers['ali-live-timestamp'] : undefined) ?? query.t ?? (typeof body.t === 'string' ? body.t : undefined),
      signature: (typeof request.headers['ali-live-signature'] === 'string' ? request.headers['ali-live-signature'] : undefined) ?? query.sign ?? (typeof body.sign === 'string' ? body.sign : undefined),
      domain: query.domain ?? (typeof body.domain === 'string' ? body.domain : undefined),
      callbackHost: typeof request.headers.host === 'string' ? request.headers.host : request.hostname,
    });
    if (!sigOk) {
      return reply.status(403).send({ error: { code: 'LIVE_FORBIDDEN', message: '录制回调签名校验失败' } });
    }

    const streamName = String(body.stream ?? body.id ?? query.stream ?? query.id ?? '').trim();
    const ossUri = typeof body.uri === 'string' ? body.uri.trim().replace(/^\/+/, '') : '';
    const directUrl = typeof body.video_url === 'string' ? body.video_url.trim() : '';
    const duration = Math.max(0, Math.round(Number(body.duration ?? 0) || 0));

    if (!streamName || (!ossUri && !directUrl)) {
      throw new LiveError('LIVE_INVALID_REQUEST', 400, '缺少推流名或录制文件地址');
    }
    const room = await repo.findRoomByStreamName(streamName);
    if (!room) {
      return { ok: true, ignored: true, reason: 'stream_not_bound' };
    }
    const currentNow = now();
    if (!room.autoRecordReplay) {
      await repo.recordStreamEvent({
        roomId: room.id,
        eventType: 'record_ready',
        source: 'aliyun_webhook',
        payload: { stream_name: streamName, uri: ossUri, skipped: true, reason: 'auto_record_disabled' },
        now: currentNow,
      });
      return {
        ok: true,
        skipped: true,
        room_id: room.id,
        replay_enabled: room.replayEnabled,
      };
    }

    let videoUrl = directUrl;
    let videoAssetId: string | null = room.videoAssetId;
    let videoOssKey: string | null = ossUri || room.videoOssKey;
    let videoSourceType: 'oss' | 'url' = directUrl ? 'url' : 'oss';

    if (ossUri && !directUrl) {
      const mediaId = randomUUID();
      const asset = await repo.createMediaAsset({
        id: mediaId,
        kind: 'video',
        storageProvider: 'oss',
        ossKey: ossUri,
        storageKey: `oss:${ossUri}`,
        publicUrl: `/v1/private-content/live/media/${mediaId}`,
        mimeType: 'video/mp4',
        sizeBytes: Math.max(0, Math.round(Number(body.file_size ?? 0) || 0)),
        durationSeconds: duration || null,
      });
      videoUrl = asset.publicUrl;
      videoAssetId = asset.id;
      videoOssKey = ossUri;
      videoSourceType = 'oss';
    }

    const shouldEnableReplay = room.autoRecordReplay && (room.status === 'ended' || room.pushStatus === 'ended');
    const updated = await repo.updateRoom(room.id, {
      videoSourceType,
      videoUrl,
      videoAssetId,
      videoOssKey,
      videoDurationSeconds: duration || room.videoDurationSeconds,
      ...(shouldEnableReplay ? { replayEnabled: true } : {}),
    });
    await repo.recordStreamEvent({
      roomId: room.id,
      eventType: 'record_ready',
      source: 'aliyun_webhook',
      payload: { stream_name: streamName, uri: ossUri, video_url: videoUrl, duration },
      now: currentNow,
    });
    if (updated) await broadcastRoomState(updated);
    return {
      ok: true,
      room_id: room.id,
      video_url: videoUrl,
      replay_enabled: updated?.replayEnabled ?? room.replayEnabled,
    };
  });

  // 本地验收专用推流模拟器（生产环境自动禁用）
  app.post('/v1/private-content/live/admin/rooms/:roomId/stream-simulate', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    if (!dependencies.allowDevAuth) {
      throw new LiveError('LIVE_FORBIDDEN', 403, '仅本地验收环境支持模拟推流');
    }
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const body = parseBody(streamSimulateBody, request.body);
    const currentNow = now();

    let updated: LiveRoom | null = null;
    if (body.action === 'publish' || body.action === 'resume') {
      updated = await repo.updateRoom(room.id, {
        streamMode: 'rtmp',
        status: 'live',
        pushStatus: 'pushing',
        actualStartedAt: room.actualStartedAt ? new Date(room.actualStartedAt) : currentNow,
        endedAt: null,
        lastPushAt: currentNow,
      });
      await repo.recordStreamEvent({
        roomId: room.id,
        eventType: 'publish',
        source: 'local_sim',
        payload: { action: body.action, operator: actor.username },
        now: currentNow,
      });
    } else if (body.action === 'interrupt') {
      updated = await repo.updateRoom(room.id, {
        pushStatus: 'interrupted',
        lastPushDoneAt: currentNow,
      });
      await repo.recordStreamEvent({
        roomId: room.id,
        eventType: 'publish_done',
        source: 'local_sim',
        payload: { action: 'interrupt', operator: actor.username },
        now: currentNow,
      });
    } else if (body.action === 'end_with_record') {
      const nextVideoUrl = body.record_video_url || room.videoUrl || '/v1/private-content/live/media/00000000-0000-4000-8000-000000000001';
      updated = await repo.updateRoom(room.id, {
        status: 'ended',
        endedAt: currentNow,
        pushStatus: 'ended',
        lastPushDoneAt: currentNow,
        videoUrl: nextVideoUrl,
        videoDurationSeconds: body.record_duration_seconds ?? (room.videoDurationSeconds || 1800),
        replayEnabled: room.autoRecordReplay,
      });
      await repo.recordStreamEvent({
        roomId: room.id,
        eventType: 'record_ready',
        source: 'local_sim',
        payload: { video_url: nextVideoUrl, auto_replay: room.autoRecordReplay, operator: actor.username },
        now: currentNow,
      });
    }
    if (!updated) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    await broadcastRoomState(updated);
    return {
      room: serializeRoomForAdmin(updated, hub.getRealOnlineCount(updated.id), currentNow, streamConfig),
    };
  });

  // ═══════════════════════════════ 9. 电脑网页录屏开播台（特邀讲师令牌 + 本机 WebRTC 信令 + 自动录制上传） ═══════════════════════════════

  async function resolveStudioActor(
    request: FastifyRequest,
    roomId: string,
  ): Promise<{
    kind: 'super' | 'operator' | 'guest';
    id: string;
    username: string;
    displayName: string;
    badgeLabel: '主持人' | '助教';
  } | null> {
    const currentNow = now();
    const adminActor = await resolveLiveAdminActor(request, dependencies.adminService, repo, currentNow, dependencies.superAccountConfig);
    if (adminActor) {
      return {
        kind: adminActor.role,
        id: adminActor.id,
        username: adminActor.username,
        displayName: adminActor.displayName,
        badgeLabel: adminActor.badgeLabel,
      };
    }
    const query = (request.query ?? {}) as { studio_token?: string; token?: string };
    const headerToken = typeof request.headers['x-live-studio-token'] === 'string'
      ? request.headers['x-live-studio-token'].trim()
      : '';
    const rawToken = headerToken || (query.studio_token ?? query.token ?? '').trim();
    if (!rawToken || !/^livest_[A-Za-z0-9_-]{24,128}$/.test(rawToken)) {
      return null;
    }
    const tokenRecord = await repo.findValidStudioToken(hashToken(rawToken), roomId, currentNow);
    if (!tokenRecord) return null;
    return {
      kind: 'guest',
      id: tokenRecord.id,
      username: `guest-${tokenRecord.id.slice(0, 8)}`,
      displayName: tokenRecord.speakerName || tokenRecord.label || '特邀讲师',
      badgeLabel: '主持人',
    };
  }

  // 管理端：生成/查看/作废单场特邀讲师专属开播链接（超管 + 场控助教可用）
  app.get('/v1/private-content/live/admin/rooms/:roomId/studio-tokens', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const tokens = await repo.listStudioTokens(room.id);
    return {
      tokens: tokens.map((t) => ({
        id: t.id,
        room_id: t.roomId,
        label: t.label,
        speaker_name: t.speakerName,
        expires_at: t.expiresAt,
        revoked_at: t.revokedAt,
        created_by: t.createdBy,
        created_at: t.createdAt,
      })),
    };
  });

  app.post('/v1/private-content/live/admin/rooms/:roomId/studio-tokens', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const roomId = String((request.params as { roomId?: string }).roomId ?? '');
    const room = await repo.findRoomById(roomId);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const body = parseBody(studioTokenCreateBody, request.body);
    const currentNow = now();
    const rawToken = createOpaqueToken('livest');
    const expiresAt = new Date(currentNow.getTime() + body.ttl_hours * 3600 * 1000);
    const created = await repo.createStudioToken({
      roomId: room.id,
      tokenHash: hashToken(rawToken),
      label: body.label,
      speakerName: body.speaker_name || room.speakerName || body.label,
      expiresAt,
      createdBy: actor.username,
      now: currentNow,
    });
    return reply.status(201).send({
      token_info: {
        id: created.id,
        room_id: created.roomId,
        label: created.label,
        speaker_name: created.speakerName,
        expires_at: created.expiresAt,
        created_at: created.createdAt,
      },
      studio_token: rawToken,
      studio_path: `/studio/${room.roomCode}?token=${encodeURIComponent(rawToken)}`,
    });
  });

  app.post('/v1/private-content/live/admin/rooms/:roomId/studio-tokens/:tokenId/revoke', async (request, reply) => {
    const actor = await requireLiveConsoleActor(request, reply, dependencies.adminService, repo, now(), dependencies.superAccountConfig);
    if (!actor) return;
    const { roomId, tokenId } = request.params as { roomId?: string; tokenId?: string };
    const ok = await repo.revokeStudioToken(String(roomId ?? ''), String(tokenId ?? ''), now());
    if (!ok) throw new LiveError('LIVE_NOT_FOUND', 404, '开播令牌不存在或已失效');
    return { ok: true };
  });

  // 电脑网页录屏开播台：校验身份并返回场次与推流模式
  app.get('/v1/private-content/live/studio/:roomCode/session', async (request, reply) => {
    const roomCode = String((request.params as { roomCode?: string }).roomCode ?? '');
    let room = await repo.findRoomByCode(roomCode);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const studioActor = await resolveStudioActor(request, room.id);
    if (!studioActor) {
      return reply.status(401).send({
        error: { code: 'LIVE_UNAUTHORIZED', message: '无权进入开播台，请登录管理后台或使用有效的特邀讲师专属链接' },
      });
    }
    if (room.streamMode === 'rtmp' && !room.streamName) {
      room = (await repo.updateRoom(room.id, { streamName: generateStreamName(room.roomCode) })) ?? room;
    }
    const currentNow = now();
    const urls = room.streamName
      ? buildRoomStreamUrls(streamConfig, {
          appName: room.streamAppName,
          streamName: room.streamName,
          customFlvUrl: room.customFlvUrl,
          customHlsUrl: room.customHlsUrl,
          now: currentNow,
        })
      : null;
    // 开播台安全防线：无论主播是超管、主账号还是特邀讲师，均严禁下发被屏蔽评论（防止共享全屏时意外曝光）
    const rawStudioMessages = await repo.listMessagesForConsole(room.id, 100);
    const messages = rawStudioMessages.filter((m) => m.status === 'visible');
    const activeLock = hub.getActiveBroadcaster(room.id, currentNow.getTime());
    const actorKey = `${studioActor.kind}:${studioActor.id}`;
    const isLockedByOther = Boolean(activeLock && activeLock.actorKey !== actorKey);
    const studioRoom = serializeRoomForAdmin(room, hub.getRealOnlineCount(room.id), currentNow, streamConfig, activeLock);
    // 开播台安全脱敏：绝不向直播人页面下发真实在线/真实点赞/基数等内部风控数值，防止共享屏幕穿帮
    const {
      real_online_count: _ro,
      real_like_count: _rl,
      online_multiplier: _om,
      online_base: _ob,
      like_multiplier: _lm,
      like_base: _lb,
      peak_real_online: _pro,
      total_enter_count: _tec,
      ...safeStudioRoom
    } = studioRoom;
    return {
      actor: {
        kind: studioActor.kind,
        id: studioActor.id,
        display_name: studioActor.displayName,
        badge_label: studioActor.badgeLabel,
      },
      room: safeStudioRoom,
      active_broadcaster: serializeBroadcasterLock(activeLock),
      is_locked_by_other: isLockedByOther,
      can_force_takeover: studioActor.kind === 'super',
      transport_mode: streamConfig.configured ? 'aliyun_rtmp_bridge' : 'local_webrtc',
      rtmp_bridge_configured: streamConfig.configured,
      rts_configured: streamConfig.configured,
      credentials: urls
        ? {
            obs_server: urls.obsServer,
            obs_stream_key: urls.obsStreamKey,
            rts_push_url: urls.rtsPushUrl,
            whip_push_url: urls.whipPushUrl,
            flv_play_url: urls.flvPlayUrl,
            hls_play_url: urls.hlsPlayUrl,
          }
        : null,
      messages: messages.map(serializePublicMessage),
    };
  });

  // 开播台 SSE（接收观众评论、人数变化以及本机 WebRTC 观众拉流请求）
  app.get('/v1/private-content/live/studio/:roomCode/stream', async (request, reply) => {
    const roomCode = String((request.params as { roomCode?: string }).roomCode ?? '');
    const room = await repo.findRoomByCode(roomCode);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const studioActor = await resolveStudioActor(request, room.id);
    if (!studioActor) {
      return reply.status(401).send({
        error: { code: 'LIVE_UNAUTHORIZED', message: '无权连接开播台信令' },
      });
    }

    writeSseHeaders(request, reply, dependencies.customerWebOrigins);
    const clientId = randomUUID();
    const client = {
      id: clientId,
      roomId: room.id,
      kind: 'studio' as const,
      viewerUserId: null,
      res: reply.raw,
    };
    hub.addClient(client);
    const realOnlineNow = hub.getRealOnlineCount(room.id);
    hub.sendToClient(client, 'connected', {
      room_id: room.id,
      client_id: clientId,
      display_online_count: computeDisplayCount(
        realOnlineNow,
        room.onlineMultiplier,
        room.onlineBase,
        room.showOnlineCount,
      ),
      display_like_count: computeDisplayCount(
        room.realLikeCount,
        room.likeMultiplier,
        room.likeBase,
        room.showLikeCount,
      ),
      server_now: now().getTime(),
    });

    request.raw.on('close', () => {
      hub.removeClient(room.id, clientId);
    });
  });

  // 开播台状态切换（开始直播 / 暂停中断 / 恢复 / 结束直播）
  app.post('/v1/private-content/live/studio/:roomCode/state', async (request, reply) => {
    const roomCode = String((request.params as { roomCode?: string }).roomCode ?? '');
    const room = await repo.findRoomByCode(roomCode);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const studioActor = await resolveStudioActor(request, room.id);
    if (!studioActor) {
      return reply.status(401).send({
        error: { code: 'LIVE_UNAUTHORIZED', message: '无权操作开播状态' },
      });
    }
    const body = parseBody(studioStateBody, request.body);
    const currentNow = now();
    const ensureStreamName = room.streamName || generateStreamName(room.roomCode);
    const actorKey = `${studioActor.kind}:${studioActor.id}`;
    const sessionId = body.studio_session_id || `${actorKey}:${currentNow.getTime()}`;

    let updated: LiveRoom | null = null;
    if (body.action === 'start' || body.action === 'resume') {
      if (body.force_takeover && studioActor.kind !== 'super') {
        return reply.status(403).send({
          error: { code: 'LIVE_FORBIDDEN', message: '仅平台超管可强制接管正在直播的房间' },
        });
      }
      const lockRes = hub.acquireBroadcaster(
        room.id,
        {
          sessionId,
          actorKey,
          actorKind: studioActor.kind,
          actorId: studioActor.id,
          displayName: studioActor.displayName,
        },
        { force: Boolean(body.force_takeover), nowMs: currentNow.getTime() },
      );
      if (!lockRes.ok) {
        return reply.status(409).send({
          error: {
            code: 'LIVE_ROOM_BUSY',
            message: `当前直播间正由「${lockRes.holder.displayName}」直播中，暂无法同时开播`,
          },
          active_broadcaster: serializeBroadcasterLock(lockRes.holder),
          can_force_takeover: studioActor.kind === 'super',
        });
      }
      if (body.action === 'start') hub.clearRelay(room.id);
      const nextDelay = body.push_delay_seconds !== undefined ? body.push_delay_seconds : room.pushDelaySeconds;
      const nextAutoRecord = body.action === 'start' && body.record_enabled !== undefined
        ? body.record_enabled
        : room.autoRecordReplay;
      updated = await repo.updateRoom(room.id, {
        streamMode: 'rtmp',
        streamName: ensureStreamName,
        status: 'live',
        pushStatus: 'pushing',
        pushDelaySeconds: nextDelay,
        autoRecordReplay: nextAutoRecord,
        actualStartedAt: room.actualStartedAt ? new Date(room.actualStartedAt) : currentNow,
        endedAt: null,
        lastPushAt: currentNow,
      });
      hub.setRelayDelay(room.id, nextDelay);
      hub.sendToStudio(room.id, 'broadcaster_changed', {
        room_id: room.id,
        active_broadcaster: serializeBroadcasterLock(lockRes.lock),
      });
      await repo.recordStreamEvent({
        roomId: room.id,
        eventType: 'publish',
        source: body.transport === 'aliyun_rts' || body.transport === 'aliyun_rtmp_bridge' ? 'aliyun_webhook' : 'admin',
        payload: {
          action: body.action,
          transport: body.transport,
          record_enabled: nextAutoRecord,
          force_takeover: Boolean(body.force_takeover),
          actor: studioActor.displayName,
        },
        now: currentNow,
      });
    } else if (body.action === 'interrupt') {
      const existingLock = hub.getActiveBroadcaster(room.id, currentNow.getTime());
      if (existingLock && existingLock.actorKey !== actorKey && studioActor.kind !== 'super') {
        return reply.status(409).send({
          error: {
            code: 'LIVE_ROOM_BUSY',
            message: `当前直播间正由「${existingLock.displayName}」直播中，无权中断对方推流`,
          },
        });
      }
      updated = await repo.updateRoom(room.id, {
        pushStatus: 'interrupted',
        lastPushDoneAt: currentNow,
      });
      await repo.recordStreamEvent({
        roomId: room.id,
        eventType: 'manual_interrupt',
        source: 'admin',
        payload: { actor: studioActor.displayName },
        now: currentNow,
      });
    } else if (body.action === 'end') {
      const existingLock = hub.getActiveBroadcaster(room.id, currentNow.getTime());
      if (existingLock && existingLock.actorKey !== actorKey && studioActor.kind !== 'super') {
        return reply.status(409).send({
          error: {
            code: 'LIVE_ROOM_BUSY',
            message: `当前直播间正由「${existingLock.displayName}」直播中，仅本人或平台超管可结束本场直播`,
          },
        });
      }
      hub.releaseBroadcaster(room.id);
      hub.clearRelay(room.id);
      hub.sendToStudio(room.id, 'broadcaster_changed', {
        room_id: room.id,
        active_broadcaster: null,
      });
      updated = await repo.updateRoom(room.id, {
        status: 'ended',
        endedAt: currentNow,
        pushStatus: 'ended',
        lastPushDoneAt: currentNow,
      });
      await repo.recordStreamEvent({
        roomId: room.id,
        eventType: 'publish_done',
        source: 'admin',
        payload: { action: 'end', actor: studioActor.displayName },
        now: currentNow,
      });
    }

    if (!updated) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    await broadcastRoomState(updated);
    if ((body.action === 'start' || body.action === 'resume') && body.transport === 'local_webrtc') {
      hub.broadcastPublic(room.id, 'studio_live_ready', {
        room_id: room.id,
        transport: 'local_webrtc',
        push_delay_seconds: updated.pushDelaySeconds,
        server_now: currentNow.getTime(),
      });
    }
    return {
      room: serializeRoomForAdmin(
        updated,
        hub.getRealOnlineCount(updated.id),
        currentNow,
        streamConfig,
        hub.getActiveBroadcaster(updated.id, currentNow.getTime()),
      ),
    };
  });

  // 实时调整推流延迟时长（0 秒极速 / 3-300 秒安全延迟推流）
  app.post('/v1/private-content/live/studio/:roomCode/delay', async (request, reply) => {
    const roomCode = String((request.params as { roomCode?: string }).roomCode ?? '');
    const room = await repo.findRoomByCode(roomCode);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const studioActor = await resolveStudioActor(request, room.id);
    if (!studioActor) {
      return reply.status(401).send({ error: { code: 'LIVE_UNAUTHORIZED', message: '无权调整延迟推流设置' } });
    }
    const body = parseBody(studioDelayBody, request.body);
    const updated = await repo.updateRoom(room.id, { pushDelaySeconds: body.push_delay_seconds });
    if (!updated) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    hub.setRelayDelay(room.id, updated.pushDelaySeconds);
    await broadcastRoomState(updated);
    return { push_delay_seconds: updated.pushDelaySeconds };
  });

  // 紧急清空延迟缓冲区（安全垫播纠错：丢弃尚未发送给观众的延迟画面）
  app.post('/v1/private-content/live/studio/:roomCode/purge-delay', async (request, reply) => {
    const roomCode = String((request.params as { roomCode?: string }).roomCode ?? '');
    const room = await repo.findRoomByCode(roomCode);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const studioActor = await resolveStudioActor(request, room.id);
    if (!studioActor) {
      return reply.status(401).send({ error: { code: 'LIVE_UNAUTHORIZED', message: '无权清空缓冲' } });
    }
    const dropped = hub.purgeDelayedQueue(room.id);
    return { ok: true, dropped_chunks: dropped };
  });

  // 开播台快捷发送主持人消息
  app.post('/v1/private-content/live/studio/:roomCode/messages', async (request, reply) => {
    const roomCode = String((request.params as { roomCode?: string }).roomCode ?? '');
    const room = await repo.findRoomByCode(roomCode);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const studioActor = await resolveStudioActor(request, room.id);
    if (!studioActor) {
      return reply.status(401).send({
        error: { code: 'LIVE_UNAUTHORIZED', message: '无权发言' },
      });
    }
    const body = parseBody(studioMessageBody, request.body);
    const msg = await repo.createMessage({
      roomId: room.id,
      msgType: studioActor.badgeLabel === '主持人' ? 'host' : 'assistant',
      senderUserId: null,
      senderUsername: studioActor.username,
      senderName: studioActor.displayName,
      senderBadge: studioActor.badgeLabel,
      content: body.content,
      status: 'visible',
      matchedWords: [],
      now: now(),
    });
    hub.broadcastPublic(room.id, 'message', serializePublicMessage(msg));
    return reply.status(201).send({ message: serializeConsoleMessage(msg) });
  });

  // 开播台 -> 观众 WebRTC 信令转发（offer / ice）
  app.post('/v1/private-content/live/studio/:roomCode/webrtc/signal', async (request, reply) => {
    const roomCode = String((request.params as { roomCode?: string }).roomCode ?? '');
    const room = await repo.findRoomByCode(roomCode);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const studioActor = await resolveStudioActor(request, room.id);
    if (!studioActor) {
      return reply.status(401).send({
        error: { code: 'LIVE_UNAUTHORIZED', message: '无权发送信令' },
      });
    }
    const body = parseBody(webrtcSignalBody, request.body);
    const delivered = hub.sendToClientById(room.id, body.viewer_client_id, 'rtc_signal', {
      signal_type: body.signal_type,
      payload: body.payload,
    });
    return { ok: true, delivered };
  });

  // 观众 -> 开播台 WebRTC 请求加入 & 信令转发（answer / ice）
  app.post('/v1/private-content/live/rooms/:roomCode/webrtc/join', async (request, reply) => {
    const resolved = await resolveAuthorizedViewerRoom(request, reply);
    if (!resolved) return;
    const body = parseBody(webrtcJoinBody, request.body);
    const notified = hub.sendToStudio(resolved.room.id, 'rtc_viewer_join', {
      viewer_client_id: body.viewer_client_id,
      viewer_user_id: resolved.viewer.viewerUserId,
      viewer_name: resolved.viewer.displayName,
    });
    return { ok: true, studio_notified: notified > 0 };
  });

  app.post('/v1/private-content/live/rooms/:roomCode/webrtc/signal', async (request, reply) => {
    const resolved = await resolveAuthorizedViewerRoom(request, reply);
    if (!resolved) return;
    const body = parseBody(webrtcSignalBody, request.body);
    const notified = hub.sendToStudio(resolved.room.id, 'rtc_signal', {
      viewer_client_id: body.viewer_client_id,
      signal_type: body.signal_type,
      payload: body.payload,
    });
    return { ok: true, studio_notified: notified > 0 };
  });

  // 开播台实时语音识别音频分片（16kHz 16-bit 单声道 PCM，供 AI 实时暖场理解讲师口播）
  app.post('/v1/private-content/live/studio/:roomCode/asr-chunk', async (request, reply) => {
    const roomCode = String((request.params as { roomCode?: string }).roomCode ?? '');
    const room = await repo.findRoomByCode(roomCode);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const studioActor = await resolveStudioActor(request, room.id);
    if (!studioActor) {
      return reply.status(401).send({ error: { code: 'LIVE_UNAUTHORIZED', message: '无权上报音频' } });
    }
    if (!room.aiWarmupEnabled || !aiService.enabled) {
      return { ok: true, accepted: false };
    }
    const raw = request.body;
    if (Buffer.isBuffer(raw) && raw.length > 0) {
      asrManager.pushAudioChunk(room.id, raw, now().getTime());
    }
    return { ok: true, accepted: true };
  });

  // 本机/局域网 HTTP 实时媒体中继（当某台电脑因防火墙拦截 WebRTC UDP 时，自动走标准 HTTP 5174 端口 1:1 直播）
  app.post('/v1/private-content/live/studio/:roomCode/live-chunk', async (request, reply) => {
    const roomCode = String((request.params as { roomCode?: string }).roomCode ?? '');
    const room = await repo.findRoomByCode(roomCode);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const studioActor = await resolveStudioActor(request, room.id);
    if (!studioActor) {
      return reply.status(401).send({ error: { code: 'LIVE_UNAUTHORIZED', message: '无权推送实时分片' } });
    }
    const query = (request.query ?? {}) as { seq?: string; mime?: string; session_id?: string };
    const sessionId = typeof query.session_id === 'string' && query.session_id.trim() ? query.session_id.trim() : undefined;
    if (!hub.touchBroadcaster(room.id, sessionId, now().getTime())) {
      return reply.status(409).send({
        error: { code: 'LIVE_STUDIO_TAKEN_OVER', message: '当前直播间推流已被接管，请停止推流' },
      });
    }
    const seq = Math.max(0, Math.floor(Number(query.seq ?? 0) || 0));
    const mime = typeof query.mime === 'string' && query.mime.trim()
      ? query.mime.trim()
      : 'video/webm;codecs=vp9,opus';
    const buf = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    if (buf.length === 0) {
      return { ok: true, bytes: 0 };
    }
    const shouldBridgeAliyun = Boolean(streamConfig.configured && room.streamMode === 'rtmp' && room.streamName);
    let forwarder = null;
    if (shouldBridgeAliyun && room.streamName && (seq === 0 || !hub.getRelayInfo(room.id).active)) {
      const urls = buildRoomStreamUrls(streamConfig, {
        appName: room.streamAppName,
        streamName: room.streamName,
        now: now(),
      });
      // 兼容阿里云「推流参数设置」按需录制（record_config={"NeedRecord":true/false}），不影响 auth_key 签名
      const recordConfigParam = `record_config=${encodeURIComponent(JSON.stringify({ NeedRecord: Boolean(room.autoRecordReplay) }))}`;
      const targetUrl = urls.rtmpPushUrl.includes('?')
        ? `${urls.rtmpPushUrl}&${recordConfigParam}`
        : `${urls.rtmpPushUrl}?${recordConfigParam}`;
      forwarder = {
        start: (effectiveMime: string, initChunk: Buffer | null) => {
          rtmpBridge.start(room.id, targetUrl, effectiveMime, initChunk);
        },
        write: (chunk: Buffer) => {
          rtmpBridge.writeChunk(room.id, chunk);
        },
        stop: () => {
          rtmpBridge.stop(room.id);
        },
      };
    }
    const subscribers = hub.pushRelayChunk(room.id, seq, mime, buf, room.pushDelaySeconds, forwarder);
    return {
      ok: true,
      seq,
      bytes: buf.length,
      subscribers,
      delay_seconds: room.pushDelaySeconds,
      rtmp_bridged: shouldBridgeAliyun,
    };
  });

  app.get('/v1/private-content/live/rooms/:roomCode/live.webm', async (request, reply) => {
    const resolved = await resolveAuthorizedViewerRoom(request, reply);
    if (!resolved) return;
    const relayInfo = hub.getRelayInfo(resolved.room.id);
    if (!relayInfo.active) {
      return reply.status(404).send({ error: { code: 'LIVE_NOT_FOUND', message: '实时中继流尚未就绪' } });
    }

    const origin = request.headers.origin;
    const headers: Record<string, string> = {
      'Content-Type': relayInfo.mimeType,
      'X-Live-Mime': relayInfo.mimeType,
      'Cache-Control': 'no-store, no-cache',
      'X-Accel-Buffering': 'no',
    };
    if (typeof origin === 'string' && origin) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Credentials'] = 'true';
      headers['Access-Control-Expose-Headers'] = 'X-Live-Mime';
    }
    reply.hijack();
    reply.raw.writeHead(200, headers);

    const subId = randomUUID();
    const ok = hub.subscribeRelay(resolved.room.id, subId, reply.raw);
    if (!ok) {
      try { reply.raw.end(); } catch { /* ignore */ }
      return;
    }
    request.raw.on('close', () => {
      hub.unsubscribeRelay(resolved.room.id, subId);
    });
  });

  // 开播台停播后自动上传浏览器本地录制的 WebM/MP4 视频并挂接为回放
  app.post('/v1/private-content/live/studio/:roomCode/recording', async (request, reply) => {
    const roomCode = String((request.params as { roomCode?: string }).roomCode ?? '');
    const room = await repo.findRoomByCode(roomCode);
    if (!room) throw new LiveError('LIVE_NOT_FOUND', 404, '直播间不存在');
    const studioActor = await resolveStudioActor(request, room.id);
    if (!studioActor) {
      return reply.status(401).send({
        error: { code: 'LIVE_UNAUTHORIZED', message: '无权上传录制回放' },
      });
    }
    if (!liveUploadDir) {
      throw new LiveError('LIVE_INVALID_REQUEST', 400, '服务端未配置本地录制上传目录');
    }
    const part = await request.file();
    if (!part) throw new LiveError('LIVE_MEDIA_INVALID', 400, '缺少录制视频文件');
    const mime = part.mimetype.split(';')[0].trim().toLowerCase() as keyof typeof allowedLocalMedia;
    if (mime !== 'video/webm' && mime !== 'video/mp4') {
      await drainPart(part);
      throw new LiveError('LIVE_MEDIA_INVALID', 400, '录制回放仅支持 WebM 或 MP4 视频');
    }
    const query = (request.query ?? {}) as { duration_seconds?: string };
    const durationSeconds = Math.max(0, Math.round(Number(query.duration_seconds ?? 0) || 0));
    const meta = allowedLocalMedia[mime];
    const mediaId = randomUUID();
    const storageKey = `${mediaId}${meta.ext}`;
    await mkdir(liveUploadDir, { recursive: true });
    const target = join(liveUploadDir, storageKey);
    let size = 0;
    let firstBytes = Buffer.alloc(0);
    const limiter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > MAX_LOCAL_VIDEO_BYTES) {
          cb(new LiveError('LIVE_MEDIA_TOO_LARGE', 413, '录制视频超过大小限制'));
          return;
        }
        if (firstBytes.length < 12) {
          firstBytes = Buffer.concat([firstBytes, chunk]).subarray(0, 12);
        }
        cb(null, chunk);
      },
    });
    try {
      await pipeline(part.file, limiter, createWriteStream(target, { flags: 'wx', mode: 0o640 }));
      if (part.file.truncated || !hasValidMagic(mime, firstBytes)) {
        throw new LiveError('LIVE_MEDIA_INVALID', 400, '录制视频格式校验失败');
      }
      const asset = await repo.createMediaAsset({
        id: mediaId,
        kind: 'video',
        storageProvider: 'local',
        ossKey: null,
        storageKey,
        publicUrl: `/v1/private-content/live/media/${mediaId}`,
        mimeType: mime,
        sizeBytes: size,
        durationSeconds: durationSeconds || null,
      });
      const currentNow = now();
      const updated = await repo.updateRoom(room.id, {
        status: 'ended',
        endedAt: room.endedAt ? new Date(room.endedAt) : currentNow,
        pushStatus: 'ended',
        videoSourceType: 'local',
        videoUrl: asset.publicUrl,
        videoAssetId: asset.id,
        videoDurationSeconds: durationSeconds || room.videoDurationSeconds,
        ...(room.autoRecordReplay ? { replayEnabled: true } : {}),
      });
      await repo.recordStreamEvent({
        roomId: room.id,
        eventType: 'record_ready',
        source: 'admin',
        payload: { media_id: asset.id, size_bytes: size, duration_seconds: durationSeconds, actor: studioActor.displayName },
        now: currentNow,
      });
      if (updated) await broadcastRoomState(updated);
      return reply.status(201).send({
        media_id: asset.id,
        video_url: asset.publicUrl,
        replay_enabled: updated?.replayEnabled ?? room.replayEnabled,
      });
    } catch (error) {
      await rm(target, { force: true });
      throw error;
    }
  });
}
