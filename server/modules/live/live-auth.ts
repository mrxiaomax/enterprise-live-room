import type { FastifyReply, FastifyRequest } from 'fastify';

import { hashToken } from '../../security/tokens.js';
import { requireAdmin, requireSuperSession } from '../admin/admin-guard.js';
import type { AdminServicePort } from '../admin/admin-routes.js';
import type { LiveRepository } from './live-repository.js';
import {
  LiveError,
  type LiveAccountType,
  type LiveAdminActor,
  type LiveViewerSession,
} from './live-types.js';

export const LIVE_VIEWER_COOKIE = 'live_live_viewer';
export const LIVE_OPERATOR_COOKIE = 'live_live_operator';
export const LIVE_SESSION_KICKED_CODE = 'LIVE_SESSION_KICKED';
export const LIVE_SESSION_KICKED_MESSAGE = '该账号已在另一台设备登录，当前设备已下线，请重新登录';

export interface LiveSuperAccountConfig {
  /** 指定企业 ID 列表：仅这些企业的「主账号（accountType === 'main'）」自动识别为平台超管 */
  companyIds?: readonly string[];
  /** 额外精确指定的系统账号用户名白名单（不区分大小写） */
  usernames?: readonly string[];
}

export function readLiveSuperAccountConfig(env: NodeJS.ProcessEnv = process.env): LiveSuperAccountConfig {
  const parseList = (raw?: string): string[] =>
    (raw ?? '')
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

  const hasExplicitCompanies = env.LIVE_SUPER_COMPANY_IDS !== undefined;
  const companyIds = hasExplicitCompanies
    ? parseList(env.LIVE_SUPER_COMPANY_IDS)
    : parseList(env.LEGACY_TENANT_COMPANY_ID);
  const usernames = parseList(env.LIVE_SUPER_USERNAMES);
  return { companyIds, usernames };
}

export function isSuperViewerSession(
  viewer: Pick<LiveViewerSession, 'username' | 'companyId' | 'accountType'>,
  config?: LiveSuperAccountConfig,
): boolean {
  if (!config) return false;
  const usernames = config.usernames ?? [];
  if (usernames.length > 0) {
    const lower = viewer.username.trim().toLowerCase();
    if (usernames.some((u) => u.trim().toLowerCase() === lower)) {
      return true;
    }
  }
  const companyIds = config.companyIds ?? [];
  if (companyIds.length > 0 && viewer.accountType === 'main' && viewer.companyId) {
    const cid = String(viewer.companyId).trim();
    if (companyIds.some((c) => c.trim() === cid)) {
      return true;
    }
  }
  return false;
}

export interface VerifiedSystemAccount {
  viewerUserId: string;
  username: string;
  displayName: string;
  companyId: string | null;
  companyName: string;
  accountType: LiveAccountType;
  expiresAtMs?: number | null;
}

export type ViewerCredentialVerifier = (
  username: string,
  password: string,
  now: Date,
) => Promise<VerifiedSystemAccount | null>;

export interface DevViewerAccount {
  username: string;
  password: string;
  viewerUserId: string;
  displayName: string;
  companyId: string;
  companyName: string;
  accountType: LiveAccountType;
}

/**
 * 本地验收专用演示账号（仅当 LIVE_DEV_AUTH=1 且 NODE_ENV!=='production' 时启用）：
 * 覆盖主账号、子账号、其他企业账号、体验号、演示号，便于本地无 Laravel 环境完整测试所有权限与企业可见范围。
 */
export const DEFAULT_DEV_VIEWER_ACCOUNTS: readonly DevViewerAccount[] = [
  {
    username: 'demo-boss',
    password: 'Password123!',
    viewerUserId: 'backend-1001',
    displayName: '张总（星火直播主账号）',
    companyId: '1001',
    companyName: '星火直播科技',
    accountType: 'main',
  },
  {
    username: 'demo-sales',
    password: 'Password123!',
    viewerUserId: 'backend-7812',
    displayName: '李明（星火直播子账号）',
    companyId: '1001',
    companyName: '星火直播科技',
    accountType: 'sub',
  },
  {
    username: 'demo-partner',
    password: 'Password123!',
    viewerUserId: 'backend-9001',
    displayName: '王总监（星火制造）',
    companyId: '9001',
    companyName: '星火智能制造有限公司',
    accountType: 'main',
  },
  {
    username: 'demo-trial',
    password: 'Password123!',
    viewerUserId: 'backend-9501',
    displayName: '陈经理（体验号）',
    companyId: '9500',
    companyName: '体验企业',
    accountType: 'trial',
  },
  {
    username: 'demo-sandbox',
    password: 'Password123!',
    viewerUserId: 'backend-9901',
    displayName: '演示访客（演示号）',
    companyId: '9900',
    companyName: '演示沙箱企业',
    accountType: 'demo',
  },
];

export interface LaravelVerifierOptions {
  clientLoginUrl?: string;
  fetchImpl?: typeof fetch;
  resolveCompany?: (backendAccountId: string) => Promise<string | null>;
  resolveStaffName?: (backendAccountId: string) => Promise<string | null>;
  allowDevAccounts?: boolean;
  devAccounts?: readonly DevViewerAccount[];
}

/**
 * 观众端系统账号密码校验器：
 * - 调用 Laravel `/api/login`（CLIENT_LOGIN_URL）时显式携带 `User-Agent: node-fetch/live-room` 且不带 `X-Client-Type`，
 *   由 Laravel `LoginSessionService::clientOf` 判定为 `service`，直接跳过 `cr_login_sessions` 签发，
 *   绝对不会挤掉用户 PC 客户端或手机 App 的单设备在线态。
 */
export function createLiveViewerVerifier(options: LaravelVerifierOptions): ViewerCredentialVerifier {
  const fetchFn = options.fetchImpl ?? fetch;
  const devAccounts = options.allowDevAccounts
    ? (options.devAccounts ?? DEFAULT_DEV_VIEWER_ACCOUNTS)
    : [];

  return async (username, password, now) => {
    const cleanUsername = username.trim();
    if (!cleanUsername || !password) return null;

    if (options.clientLoginUrl) {
      let response: Response;
      try {
        response = await fetchFn(options.clientLoginUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            // 显式声明服务端校验 UA，不传 X-Client-Type，防止触发 Laravel 单设备互踢
            'User-Agent': 'node-fetch/live-room',
          },
          body: JSON.stringify({
            username: cleanUsername,
            password,
            with_trial: '1',
          }),
          signal: AbortSignal.timeout(8_000),
        });
      } catch {
        // 如果开启了本地 dev fallback，则在 Laravel 不可达时继续尝试 devAccounts
        response = null as unknown as Response;
      }

      if (response && response.ok) {
        let body: {
          code?: unknown;
          data?: {
            id?: unknown;
            type?: unknown;
            is_trial?: unknown;
            is_demo?: unknown;
            end_time?: unknown;
            user?: { company_name?: unknown };
          };
        };
        try {
          body = (await response.json()) as typeof body;
        } catch {
          body = {};
        }

        if (body.code === 200 && body.data?.id != null) {
          const backendId = String(body.data.id);
          const isTrial = Number(body.data.is_trial ?? 0) === 1;
          const isDemo = Number(body.data.is_demo ?? 0) === 1;
          let expiresAtMs: number | null = null;
          if (isTrial) {
            const raw = body.data.end_time;
            const endMs = typeof raw === 'string' ? Date.parse(raw.replace(' ', 'T')) : NaN;
            if (!Number.isFinite(endMs) || endMs <= now.getTime()) {
              return null;
            }
            expiresAtMs = endMs;
          }

          let companyId: string | null = null;
          if (options.resolveCompany) {
            try {
              companyId = await options.resolveCompany(backendId);
            } catch {
              companyId = null;
            }
          }
          if (!companyId && Number(body.data.type) === 4) {
            companyId = backendId;
          }

          let displayName = cleanUsername;
          if (options.resolveStaffName) {
            try {
              const resolved = await options.resolveStaffName(backendId);
              if (resolved && resolved.trim()) displayName = resolved.trim();
            } catch {
              // ignore
            }
          }

          const rawCompanyName = typeof body.data.user?.company_name === 'string'
            ? body.data.user.company_name.trim()
            : '';
          const companyName = rawCompanyName && rawCompanyName !== '未设置' ? rawCompanyName : '';

          const accountType: LiveAccountType = isDemo
            ? 'demo'
            : isTrial
              ? 'trial'
              : Number(body.data.type) === 5
                ? 'sub'
                : 'main';

          return {
            viewerUserId: `backend-${backendId}`,
            username: cleanUsername,
            displayName,
            companyId,
            companyName,
            accountType,
            expiresAtMs,
          };
        }
        if (devAccounts.length === 0) {
          return null;
        }
      }
    }

    if (devAccounts.length > 0) {
      const matched = devAccounts.find(
        (item) => item.username === cleanUsername && item.password === password,
      );
      if (matched) {
        return {
          viewerUserId: matched.viewerUserId,
          username: matched.username,
          displayName: matched.displayName,
          companyId: matched.companyId,
          companyName: matched.companyName,
          accountType: matched.accountType,
          expiresAtMs: null,
        };
      }
    }

    return null;
  };
}

export async function authenticateLiveViewerState(
  request: FastifyRequest,
  repository: LiveRepository,
  now: Date,
): Promise<{ session: LiveViewerSession | null; kicked: boolean }> {
  const token = request.cookies[LIVE_VIEWER_COOKIE];
  if (!token || !/^livev_[A-Za-z0-9_-]{32,128}$/.test(token)) {
    return { session: null, kicked: false };
  }
  return repository.findViewerSessionState(hashToken(token), now);
}

export async function authenticateLiveViewer(
  request: FastifyRequest,
  repository: LiveRepository,
  now: Date,
): Promise<LiveViewerSession | null> {
  const state = await authenticateLiveViewerState(request, repository, now);
  return state.session;
}

export async function requireLiveViewer(
  request: FastifyRequest,
  reply: FastifyReply,
  repository: LiveRepository,
  now: Date,
): Promise<LiveViewerSession | null> {
  const { session, kicked } = await authenticateLiveViewerState(request, repository, now);
  if (!session) {
    reply.status(401).send({
      error: kicked
        ? { code: LIVE_SESSION_KICKED_CODE, message: LIVE_SESSION_KICKED_MESSAGE }
        : { code: 'LIVE_UNAUTHORIZED', message: '请先使用系统账号登录直播间' },
    });
    return null;
  }
  return session;
}

export async function resolveLiveAdminActor(
  request: FastifyRequest,
  adminService: AdminServicePort,
  repository: LiveRepository,
  now: Date,
  superConfig?: LiveSuperAccountConfig,
): Promise<LiveAdminActor | null> {
  const adminSession = await requireAdmin(request, adminService);
  if (adminSession && adminSession.role === 'super') {
    return {
      role: 'super',
      id: adminSession.accountId ?? 'admin',
      username: 'admin',
      displayName: '平台超管',
      badgeLabel: '主持人',
    };
  }
  const opToken = request.cookies[LIVE_OPERATOR_COOKIE];
  if (opToken && /^liveop_[A-Za-z0-9_-]{32,128}$/.test(opToken)) {
    const op = await repository.findOperatorSession(hashToken(opToken), now);
    if (op) {
      return {
        role: 'operator',
        id: op.id,
        username: op.username,
        displayName: op.displayName,
        badgeLabel: op.badgeLabel,
      };
    }
  }
  const viewer = await authenticateLiveViewer(request, repository, now);
  if (viewer) {
    if (superConfig && isSuperViewerSession(viewer, superConfig)) {
      return {
        role: 'super',
        id: viewer.viewerUserId,
        username: viewer.username,
        displayName: viewer.displayName,
        badgeLabel: '主持人',
      };
    }
    // 已获超管授权的企业内系统账号，直接以当前观众会话识别为场控/助教（免二次登录）
    const boundOp = await repository.findOperatorByUsername(viewer.username);
    if (boundOp && boundOp.active) {
      return {
        role: 'operator',
        id: boundOp.id,
        username: boundOp.username,
        displayName: boundOp.displayName,
        badgeLabel: boundOp.badgeLabel,
      };
    }
  }
  return null;
}

export async function requireLiveConsoleActor(
  request: FastifyRequest,
  reply: FastifyReply,
  adminService: AdminServicePort,
  repository: LiveRepository,
  now: Date,
  superConfig?: LiveSuperAccountConfig,
): Promise<LiveAdminActor | null> {
  const actor = await resolveLiveAdminActor(request, adminService, repository, now, superConfig);
  if (!actor) {
    const viewerState = await authenticateLiveViewerState(request, repository, now);
    reply.status(401).send({
      error: viewerState.kicked
        ? { code: LIVE_SESSION_KICKED_CODE, message: LIVE_SESSION_KICKED_MESSAGE }
        : { code: 'LIVE_UNAUTHORIZED', message: '请先登录直播管理后台' },
    });
    return null;
  }
  return actor;
}

export async function requireLiveSuperActor(
  request: FastifyRequest,
  reply: FastifyReply,
  adminService: AdminServicePort,
  repository: LiveRepository,
  now: Date,
  superConfig?: LiveSuperAccountConfig,
): Promise<LiveAdminActor | null> {
  // 如果当前是场控/助教会话而非超管，明确返回 403（而非 401）；
  // 如果已通过独立超管会话或白名单内部主账号识别为超管，直接放行免二次登录。
  const actor = await resolveLiveAdminActor(request, adminService, repository, now, superConfig);
  if (actor) {
    if (actor.role === 'super') return actor;
    reply.status(403).send({
      error: { code: 'LIVE_FORBIDDEN', message: '当前账号无权执行该超管专属操作' },
    });
    return null;
  }
  const superSession = await requireSuperSession(request, reply, adminService);
  if (!superSession) return null;
  return {
    role: 'super',
    id: superSession.accountId ?? 'admin',
    username: 'admin',
    displayName: '平台超管',
    badgeLabel: '主持人',
  };
}

export function setLiveCookie(
  reply: FastifyReply,
  name: string,
  value: string,
  expiresAt: Date,
  secureCookies: boolean,
): void {
  reply.setCookie(name, value, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookies,
    path: '/',
    expires: expiresAt,
  });
}

export function clearLiveCookie(
  reply: FastifyReply,
  name: string,
  secureCookies: boolean,
): void {
  reply.clearCookie(name, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookies,
    path: '/',
  });
}

export function assertSuperOrThrow(actor: LiveAdminActor): void {
  if (actor.role !== 'super') {
    throw new LiveError('LIVE_FORBIDDEN', 403, '仅平台超管可执行此操作');
  }
}
