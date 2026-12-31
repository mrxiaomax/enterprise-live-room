import { createHash, randomBytes } from 'node:crypto';

/**
 * 阿里云视频直播（ApsaraVideo Live）推流 / 播流 URL 鉴权与回调验签工具：
 * - 纯 node:crypto 实现，零额外运行时依赖；
 * - 鉴权算法遵循阿里云直播 URL 鉴权 A 类标准：
 *   auth_key = {timestamp}-{rand}-{uid}-{md5(uri-timestamp-rand-uid-key)}
 * - 未配置线上域名环境变量时，提供本地演示占位域名并标注 configured=false，方便本地完整验收。
 */

export interface LiveStreamProviderConfig {
  configured: boolean;
  pushDomain: string;
  pushAuthKey: string;
  playDomain: string;
  playAuthKey: string;
  playProtocol: 'https' | 'http';
  defaultAppName: string;
  authTtlSeconds: number;
  webhookSecret: string;
}

export interface LiveStreamUrls {
  configured: boolean;
  appName: string;
  streamName: string;
  obsServer: string;
  obsStreamKey: string;
  rtmpPushUrl: string;
  rtsPushUrl: string;
  whipPushUrl: string;
  flvPlayUrl: string;
  hlsPlayUrl: string;
  rtsPlayUrl: string;
  expiresAt: string;
}

function cleanDomain(raw: string | undefined): string {
  return (raw ?? '').trim().replace(/^https?:\/\//i, '').replace(/^rtmp:\/\//i, '').replace(/\/+$/, '');
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function readLiveStreamConfig(env: NodeJS.ProcessEnv = process.env): LiveStreamProviderConfig {
  const pushDomain = cleanDomain(env.LIVE_PUSH_DOMAIN);
  const playDomain = cleanDomain(env.LIVE_PLAY_DOMAIN);
  const configured = Boolean(pushDomain && playDomain);
  return {
    configured,
    pushDomain: pushDomain || 'push.live.local',
    pushAuthKey: (env.LIVE_PUSH_AUTH_KEY ?? '').trim(),
    playDomain: playDomain || 'play.live.local',
    playAuthKey: (env.LIVE_PLAY_AUTH_KEY ?? '').trim(),
    playProtocol: env.LIVE_PLAY_PROTOCOL === 'http' ? 'http' : 'https',
    defaultAppName: (env.LIVE_APP_NAME ?? '').trim() || 'entlive-stream',
    authTtlSeconds: positiveInt(env.LIVE_AUTH_TTL_SECONDS, 4 * 60 * 60),
    webhookSecret: (env.LIVE_WEBHOOK_SECRET ?? '').trim(),
  };
}

function md5Hex(input: string): string {
  return createHash('md5').update(input, 'utf8').digest('hex');
}

/** 阿里云直播 A 类 URL 鉴权串 */
export function buildAliyunAuthKey(
  uri: string,
  authKey: string,
  expireUnixSeconds: number,
  rand = randomBytes(8).toString('hex'),
): string {
  const normalizedUri = uri.startsWith('/') ? uri : `/${uri}`;
  const uid = '0';
  const hash = md5Hex(`${normalizedUri}-${expireUnixSeconds}-${rand}-${uid}-${authKey}`);
  return `${expireUnixSeconds}-${rand}-${uid}-${hash}`;
}

export function generateStreamName(roomCode: string): string {
  const safeCode = roomCode.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'room';
  const suffix = randomBytes(4).toString('hex');
  return `live_${safeCode}_${suffix}`;
}

export function buildRoomStreamUrls(
  config: LiveStreamProviderConfig,
  input: {
    appName?: string;
    streamName: string;
    customFlvUrl?: string | null;
    customHlsUrl?: string | null;
    now: Date;
    rand?: string;
  },
): LiveStreamUrls {
  const appName = (input.appName || config.defaultAppName).replace(/^\/+|\/+$/g, '') || 'entlive-stream';
  const streamName = input.streamName.replace(/^\/+|\/+$/g, '');
  const expireUnix = Math.floor(input.now.getTime() / 1000) + config.authTtlSeconds;
  const expiresAt = new Date(expireUnix * 1000).toISOString();

  const pushUri = `/${appName}/${streamName}`;
  const pushAuth = config.pushAuthKey
    ? `?auth_key=${buildAliyunAuthKey(pushUri, config.pushAuthKey, expireUnix, input.rand)}`
    : '';
  const obsServer = `rtmp://${config.pushDomain}/${appName}`;
  const obsStreamKey = `${streamName}${pushAuth}`;
  const rtmpPushUrl = `${obsServer}/${obsStreamKey}`;
  const rtsPushUrl = `artc://${config.pushDomain}/${appName}/${streamName}${pushAuth}`;
  const whipPushUrl = config.configured
    ? `https://${config.pushDomain}/${appName}/${streamName}.whip${pushAuth}`
    : '';

  const flvUri = `/${appName}/${streamName}.flv`;
  const hlsUri = `/${appName}/${streamName}.m3u8`;
  const rtsPlayUri = `/${appName}/${streamName}`;
  const flvAuth = config.playAuthKey
    ? `?auth_key=${buildAliyunAuthKey(flvUri, config.playAuthKey, expireUnix, input.rand)}`
    : '';
  const hlsAuth = config.playAuthKey
    ? `?auth_key=${buildAliyunAuthKey(hlsUri, config.playAuthKey, expireUnix, input.rand)}`
    : '';
  const rtsPlayAuth = config.playAuthKey
    ? `?auth_key=${buildAliyunAuthKey(rtsPlayUri, config.playAuthKey, expireUnix, input.rand)}`
    : '';

  const autoFlv = config.configured
    ? `${config.playProtocol}://${config.playDomain}${flvUri}${flvAuth}`
    : '';
  const autoHls = config.configured
    ? `${config.playProtocol}://${config.playDomain}${hlsUri}${hlsAuth}`
    : '';
  const autoRtsPlay = config.configured
    ? `artc://${config.playDomain}${rtsPlayUri}${rtsPlayAuth}`
    : '';

  return {
    configured: config.configured,
    appName,
    streamName,
    obsServer,
    obsStreamKey,
    rtmpPushUrl,
    rtsPushUrl,
    whipPushUrl,
    flvPlayUrl: (input.customFlvUrl ?? '').trim() || autoFlv,
    hlsPlayUrl: (input.customHlsUrl ?? '').trim() || autoHls,
    rtsPlayUrl: autoRtsPlay,
    expiresAt,
  };
}

/**
 * 校验阿里云视频直播回调签名（推流状态回调 / 录制回调通用）：
 * 阿里云在请求头（ALI-LIVE-TIMESTAMP / ALI-LIVE-SIGNATURE）或查询参数（t / sign）中传入时间戳与签名：
 * - 推流回调官方规则：`md5("${推流域名}|${ALI-LIVE-TIMESTAMP}|${key}")`
 * - 录制回调官方规则：`md5("${回调地址的域名}|${ALI-LIVE-TIMESTAMP}|${key}")`
 * - 同时兼容自定义 `x-live-webhook-secret` 直传与 `playDomain` / `domain` 参数签名。
 */
export function verifyAliyunWebhookSignature(
  config: LiveStreamProviderConfig,
  params: {
    headerSecret?: string;
    timestamp?: string;
    signature?: string;
    domain?: string;
    callbackHost?: string;
  },
): boolean {
  if (!config.webhookSecret) return true;
  if (params.headerSecret && params.headerSecret === config.webhookSecret) {
    return true;
  }
  const ts = (params.timestamp ?? '').trim();
  const sig = (params.signature ?? '').trim().toLowerCase();
  if (!ts || !sig) return false;
  const cleanHost = (params.callbackHost ?? '').trim().replace(/:\d+$/, '');
  const domains = new Set<string>([
    config.pushDomain,
    config.playDomain,
    ...(params.domain ? [params.domain.trim()] : []),
    ...(cleanHost ? [cleanHost] : []),
  ]);
  const candidates = [
    md5Hex(`${config.webhookSecret}|${ts}`),
    md5Hex(`${config.webhookSecret}${ts}`),
    ...Array.from(domains)
      .filter(Boolean)
      .map((d) => md5Hex(`${d}|${ts}|${config.webhookSecret}`)),
  ];
  return candidates.includes(sig);
}
