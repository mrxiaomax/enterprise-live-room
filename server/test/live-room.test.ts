import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { COOKIE_NAME } from '../src/modules/admin/admin-guard.js';
import { createLiveViewerVerifier, type LiveSuperAccountConfig } from '../src/modules/live/live-auth.js';
import { LiveRoomHub } from '../src/modules/live/live-hub.js';
import { createLiveAiService, type LiveAiService } from '../src/modules/live/live-ai-service.js';
import { LiveAsrManager } from '../src/modules/live/live-asr-manager.js';
import { createMemoryLiveRepository } from '../src/modules/live/live-memory-repository.js';
import {
  buildRtmpBridgeFfmpegArgs,
  LiveRtmpBridge,
  sanitizeRtmpUrl,
} from '../src/modules/live/live-rtmp-bridge.js';
import type { LiveStreamProviderConfig } from '../src/modules/live/live-stream-provider.js';
import type { OssClient } from '../src/modules/media/oss-client.js';
import type { WechatClient } from '../src/modules/auth/wechat-client.js';
import { superAdminService } from './admin-service-stub.js';

const SUPER_TOKEN = 'admin_super_token_12345678901234567890123456789012345';

function extractCookie(setCookieHeader: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : [];
  for (const item of list) {
    if (item.startsWith(`${name}=`)) {
      return item.split(';')[0]!;
    }
  }
  return '';
}

function createMockSseResponse() {
  const chunks: string[] = [];
  let ended = false;
  const res = {
    destroyed: false,
    get writableEnded() {
      return ended;
    },
    write(chunk: string) {
      chunks.push(String(chunk));
      return true;
    },
    end(chunk?: string) {
      if (chunk) chunks.push(String(chunk));
      ended = true;
      return this;
    },
  } as unknown as ServerResponse;
  return { res, chunks, isEnded: () => ended };
}

function createStubOssClient(): OssClient {
  const store = new Map<string, Buffer>();
  return {
    maxVideoBytes: 500 * 1024 * 1024,
    keyPrefix: 'private-content',
    createUploadTicket({ key, contentType, now }) {
      return {
        url: 'https://bucket.oss-cn-beijing.aliyuncs.com',
        fields: { key, 'Content-Type': contentType, OSSAccessKeyId: 'ak', policy: 'pol', Signature: 'sig' },
        expiresAt: new Date(now.getTime() + 600_000).toISOString(),
      };
    },
    async headObject(key) {
      const buf = store.get(key);
      if (buf) return { size: buf.length, contentType: 'video/mp4' };
      if (key.includes('/incoming/')) {
        const fakeMp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
        store.set(key, fakeMp4);
        return { size: fakeMp4.length, contentType: 'video/mp4' };
      }
      return null;
    },
    async readHead(key, bytes) {
      const buf = store.get(key) ?? Buffer.alloc(0);
      return buf.subarray(0, bytes);
    },
    async copyObject(fromKey, toKey) {
      const buf = store.get(fromKey);
      if (buf) store.set(toKey, buf);
    },
    async deleteObject(key) {
      store.delete(key);
    },
    playbackUrl(key) {
      return `https://cdn.entlive.com/${key}?signed=1`;
    },
  };
}

describe('星火企业直播间 live 模块', () => {
  const apps: Array<ReturnType<typeof buildApp>> = [];

  afterEach(async () => {
    for (const app of apps.splice(0)) {
      await app.close();
    }
  });

  function setup(options: {
    nowRef?: { current: Date };
    fetchImpl?: typeof fetch;
    ossClient?: OssClient | null;
    streamConfig?: LiveStreamProviderConfig;
    superAccountConfig?: LiveSuperAccountConfig;
    allowDevAuth?: boolean;
    aiService?: LiveAiService;
    asrManager?: LiveAsrManager;
    wechatClient?: WechatClient;
    wechatAppId?: string;
    officialAccountClient?: Parameters<typeof buildApp>[0]['officialAccountClient'];
    publicOrigin?: string;
  } = {}) {
    const nowRef = options.nowRef ?? { current: new Date('2026-12-28T10:00:00.000Z') };
    const repo = createMemoryLiveRepository(
      [
        { companyId: '1001', companyName: '星火直播科技' },
        { companyId: '9001', companyName: '星火智能制造' },
      ],
      [
        {
          accountId: 'backend-1001',
          username: 'demo-boss',
          displayName: '张总（星火直播主账号）',
          companyId: '1001',
          companyName: '星火直播科技',
          accountType: 'main',
        },
        {
          accountId: 'backend-7812',
          username: 'demo-sales',
          displayName: '李明（星火直播子账号）',
          companyId: '1001',
          companyName: '星火直播科技',
          accountType: 'sub',
        },
      ],
    );
    const hub = new LiveRoomHub(0);
    const allowDev = options.allowDevAuth ?? !options.fetchImpl;
    const verifier = createLiveViewerVerifier({
      clientLoginUrl: options.fetchImpl ? 'https://laravel.test/api/login' : undefined,
      fetchImpl: options.fetchImpl,
      allowDevAccounts: allowDev,
    });
    const app = buildApp({
      authService: {
        loginWithCode: async () => { throw new Error('unused'); },
        authenticateToken: async () => null,
      },
      adminService: superAdminService(SUPER_TOKEN),
      liveRepository: repo,
      liveVerifyViewerCredentials: verifier,
      liveAllowDevAuth: allowDev,
      liveSuperAccountConfig: options.superAccountConfig,
      liveStreamConfig: options.streamConfig,
      liveHub: hub,
      liveWarmupTickMs: 0,
      liveAiService: options.aiService,
      liveAsrManager: options.asrManager,
      wechatClient: options.wechatClient,
      wechatAppId: options.wechatAppId,
      officialAccountClient: options.officialAccountClient,
      publicOrigin: options.publicOrigin,
      ossClient: options.ossClient,
      now: () => nowRef.current,
    });
    apps.push(app);
    return { app, repo, hub, nowRef };
  }

  it('观众端通过 Laravel 校验登录时使用服务端 UA 且不传 X-Client-Type（绝不挤掉 PC/App 单设备在线态），并签发独立直播会话 Cookie', async () => {
    const capturedHeaders: Record<string, string> = {};
    const mockFetch: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      headers.forEach((value, key) => { capturedHeaders[key.toLowerCase()] = value; });
      const body = JSON.parse(String(init?.body ?? '{}')) as { username: string; password: string; with_trial?: string };
      expect(body.with_trial).toBe('1');
      if (body.username === 'boss1001' && body.password === 'secret123') {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            id: 1001,
            type: 4,
            is_trial: 0,
            user: { company_name: '星火直播科技' },
          },
        }), { status: 200 });
      }
      if (body.username === 'expired-trial') {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            id: 9501,
            type: 5,
            is_trial: 1,
            end_time: '2026-12-20 00:00:00',
            user: { company_name: '过期体验企业' },
          },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 100, msg: '密码错误' }), { status: 200 });
    };

    const { app } = setup({ fetchImpl: mockFetch });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'boss1001', password: 'secret123' },
    });
    expect(loginRes.statusCode).toBe(200);
    expect(capturedHeaders['user-agent']).toMatch(/^node-fetch\//);
    expect(capturedHeaders['x-client-type']).toBeUndefined();

    const viewerCookie = extractCookie(loginRes.headers['set-cookie'], 'live_live_viewer');
    expect(viewerCookie).toMatch(/^live_live_viewer=livev_/);

    const meRes = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/auth/me',
      headers: { cookie: viewerCookie },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().viewer.company_id).toBe('1001');
    expect(meRes.json().viewer.company_name).toBe('星火直播科技');

    // 已过期的体验账号必须拒绝登录
    const expiredRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'expired-trial', password: 'any' },
    });
    expect(expiredRes.statusCode).toBe(401);
  });

  it('权限边界：超管可管理站点/专栏/场次/场控账号/全局词库；场控仅能操作实时控场台，严禁删场次或改站点配置', async () => {
    const { app } = setup();
    const superCookie = `${COOKIE_NAME}=${SUPER_TOKEN}`;

    // 1. 超管改站点名称
    const siteRes = await app.inject({
      method: 'PUT',
      url: '/v1/private-content/live/admin/site',
      headers: { cookie: superCookie },
      payload: { site_name: '星火直播企业学院', site_subtitle: '高清培训直播平台' },
    });
    expect(siteRes.statusCode).toBe(200);
    expect(siteRes.json().site_name).toBe('星火直播企业学院');

    // 2. 超管建专栏与场次
    const colRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/columns',
      headers: { cookie: superCookie },
      payload: { title: '销冠实战训练营', description: '每周三晚八点' },
    });
    expect(colRes.statusCode).toBe(201);
    const columnId = colRes.json().column.id as string;

    const roomRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
      payload: {
        room_code: 'entlive-101',
        column_id: columnId,
        title: '第一讲：私域增长方法论',
        speaker_name: '陈总',
        scheduled_start_at: '2026-12-28T10:00:00.000Z',
        video_url: 'https://cdn.example.com/demo.mp4',
        video_duration_seconds: 3600,
      },
    });
    expect(roomRes.statusCode).toBe(201);
    const roomId = roomRes.json().room.id as string;

    // 3. 超管新建场控/助教账号
    const opCreate = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/operators',
      headers: { cookie: superCookie },
      payload: {
        username: 'assistant01',
        display_name: '小火助教',
        badge_label: '助教',
        password: 'OpPassword123!',
      },
    });
    expect(opCreate.statusCode).toBe(201);
    const operatorId = opCreate.json().operator.id as string;

    // 4. 场控登录
    const opLogin = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/operator/login',
      payload: { username: 'assistant01', password: 'OpPassword123!' },
    });
    expect(opLogin.statusCode).toBe(200);
    const opCookie = extractCookie(opLogin.headers['set-cookie'], 'live_live_operator');
    expect(opCookie).toMatch(/^live_live_operator=liveop_/);

    // 5. 场控允许执行实时控场操作（带徽章发言、公告、调倍率、全体禁言）
    const opMsg = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/admin/rooms/${roomId}/messages`,
      headers: { cookie: opCookie },
      payload: { mode: 'staff', content: '欢迎各位进入直播间！' },
    });
    expect(opMsg.statusCode).toBe(201);
    expect(opMsg.json().message.sender_badge).toBe('助教');

    const opControl = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/admin/rooms/${roomId}/control`,
      headers: { cookie: opCookie },
      payload: { announcement: '今晚 20:00 准时答疑', online_multiplier: 3, online_base: 50, global_mute: true },
    });
    expect(opControl.statusCode).toBe(200);
    expect(opControl.json().room.announcement).toBe('今晚 20:00 准时答疑');

    // 6. 场控（主持人/助教）可以创建与修改直播场次、修改站点品牌配置、拉取企业列表
    const opCreateRoom = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: opCookie },
      payload: {
        title: '助教新建场次',
        speaker_name: '助教讲师',
        scheduled_start_at: '2026-12-29T12:00:00.000Z',
        video_url: 'https://cdn.example.com/op-room.mp4',
      },
    });
    expect(opCreateRoom.statusCode).toBe(201);
    const opRoomId = opCreateRoom.json().room.id as string;

    const opUpdateRoom = await app.inject({
      method: 'PUT',
      url: `/v1/private-content/live/admin/rooms/${opRoomId}`,
      headers: { cookie: opCookie },
      payload: { title: '助教修改后的场次' },
    });
    expect(opUpdateRoom.statusCode).toBe(200);
    expect(opUpdateRoom.json().room.title).toBe('助教修改后的场次');

    const opUpdateSite = await app.inject({
      method: 'PUT',
      url: '/v1/private-content/live/admin/site',
      headers: { cookie: opCookie },
      payload: { site_name: '星火直播·品牌更新' },
    });
    expect(opUpdateSite.statusCode).toBe(200);
    expect(opUpdateSite.json().site_name).toBe('星火直播·品牌更新');

    // 场控仍严禁删场次、改全局敏感词开关、建专栏、管全局词库/黑名单、管场控账号
    expect((await app.inject({
      method: 'DELETE',
      url: `/v1/private-content/live/admin/rooms/${roomId}`,
      headers: { cookie: opCookie },
    })).statusCode).toBe(403);

    expect((await app.inject({
      method: 'PUT',
      url: '/v1/private-content/live/admin/site',
      headers: { cookie: opCookie },
      payload: { builtin_words_enabled: false },
    })).statusCode).toBe(403);

    expect((await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/words',
      headers: { cookie: opCookie },
      payload: { scope: 'global', words: ['违禁词'] },
    })).statusCode).toBe(403);

    expect((await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/bans',
      headers: { cookie: opCookie },
      payload: { scope: 'global', viewer_user_id: 'backend-1001', ban_type: 'kick' },
    })).statusCode).toBe(403);

    // 7. 超管停用场控后，场控会话立刻失效
    await app.inject({
      method: 'PUT',
      url: `/v1/private-content/live/admin/operators/${operatorId}`,
      headers: { cookie: superCookie },
      payload: { active: false },
    });
    expect((await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/admin/rooms/${roomId}/console`,
      headers: { cookie: opCookie },
    })).statusCode).toBe(401);
  });

  it('定时伪直播时间偏移、时间轴自动暖场、指定客户企业可见、以及一键开放回放', async () => {
    const nowRef = { current: new Date('2026-12-28T10:00:00.000Z') };
    const { app } = setup({ nowRef });
    const superCookie = `${COOKIE_NAME}=${SUPER_TOKEN}`;

    // 观众 A（企业 1001）与 观众 B（企业 9001）登录
    const loginA = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-boss', password: 'Password123!' },
    });
    const cookieA = extractCookie(loginA.headers['set-cookie'], 'live_live_viewer');

    const loginB = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-partner', password: 'Password123!' },
    });
    const cookieB = extractCookie(loginB.headers['set-cookie'], 'live_live_viewer');

    // 创建仅限企业 1001 可见的定时直播（10:05 开播，时长 120 秒）
    const roomRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
      payload: {
        room_code: 'vip-1001',
        title: '企业内训专场',
        visibility_mode: 'companies',
        allowed_company_ids: ['1001'],
        scheduled_start_at: '2026-12-28T10:05:00.000Z',
        video_url: 'https://cdn.example.com/training.mp4',
        video_duration_seconds: 120,
      },
    });
    const roomId = roomRes.json().room.id as string;

    // 预设时间轴暖场评论（第 30 秒 & 第 90 秒）
    await app.inject({
      method: 'PUT',
      url: `/v1/private-content/live/admin/rooms/${roomId}/warmup-scripts`,
      headers: { cookie: superCookie },
      payload: {
        scripts: [
          { trigger_second: 30, nickname: '深圳林经理', content: '画面很清晰，已经开始记笔记了！' },
          { trigger_second: 90, nickname: '杭州王老师', content: '这段案例讲得太透彻了！' },
        ],
      },
    });

    // 企业 9001 不可见且禁止进入
    const lobbyB = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/lobby',
      headers: { cookie: cookieB },
    });
    expect(lobbyB.json().upcoming).toHaveLength(0);
    expect((await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/rooms/vip-1001',
      headers: { cookie: cookieB },
    })).statusCode).toBe(403);

    // 10:00 开播前 5 分钟 -> preview 状态，隐藏视频地址
    const previewRes = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/rooms/vip-1001',
      headers: { cookie: cookieA },
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.json().room.effective_status).toBe('preview');
    expect(previewRes.json().room.countdown_seconds).toBe(300);
    expect(previewRes.json().room.video_url).toBe('');

    // 10:05:45 晚进观众接入 -> live，偏移 45 秒，自动触发第 30 秒暖场（第 90 秒尚未触发）
    nowRef.current = new Date('2026-12-28T10:05:45.000Z');
    const liveRes = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/rooms/vip-1001',
      headers: { cookie: cookieA },
    });
    expect(liveRes.json().room.effective_status).toBe('live');
    expect(liveRes.json().room.playback_offset_seconds).toBe(45);
    expect(liveRes.json().room.video_url).toBe('https://cdn.example.com/training.mp4');
    expect(liveRes.json().messages).toHaveLength(1);
    expect(liveRes.json().messages[0].content).toBe('画面很清晰，已经开始记笔记了！');

    // 10:07:30 播完（已超 120 秒）-> ended
    nowRef.current = new Date('2026-12-28T10:07:30.000Z');
    const endedRes = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/rooms/vip-1001',
      headers: { cookie: cookieA },
    });
    expect(endedRes.json().room.effective_status).toBe('ended');

    // 后台一键开放回放 -> replay
    await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/admin/rooms/${roomId}/status`,
      headers: { cookie: superCookie },
      payload: { action: 'toggle_replay', replay_enabled: true },
    });
    const replayRes = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/rooms/vip-1001',
      headers: { cookie: cookieA },
    });
    expect(replayRes.json().room.effective_status).toBe('replay');
    expect(replayRes.json().room.video_url).toBe('https://cdn.example.com/training.mp4');
  });

  it('敏感词自见屏蔽、拉黑踢人（SSE 实时踢下线 + 默认隐藏历史评论）、人数点赞倍率与真实统计分离', async () => {
    const { app, hub } = setup();
    const superCookie = `${COOKIE_NAME}=${SUPER_TOKEN}`;

    const roomRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
      payload: {
        room_code: 'live-888',
        title: '新品发布会',
        status: 'live',
        scheduled_start_at: '2026-12-28T09:50:00.000Z',
        video_url: 'https://cdn.example.com/launch.mp4',
        video_duration_seconds: 3600,
        online_multiplier: 5,
        online_base: 100,
        like_multiplier: 10,
        like_base: 200,
      },
    });
    const roomId = roomRes.json().room.id as string;

    const loginA = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-boss', password: 'Password123!' },
    });
    const cookieA = extractCookie(loginA.headers['set-cookie'], 'live_live_viewer');
    const viewerAId = loginA.json().viewer.viewer_user_id as string;

    const loginB = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-sales', password: 'Password123!' },
    });
    const cookieB = extractCookie(loginB.headers['set-cookie'], 'live_live_viewer');

    // 模拟 A 和 控场台 都连上 SSE
    const sseA = createMockSseResponse();
    const sseConsole = createMockSseResponse();
    hub.addClient({ id: 'sse-a', roomId, kind: 'viewer', viewerUserId: viewerAId, res: sseA.res });
    hub.addClient({ id: 'sse-c', roomId, kind: 'console', viewerUserId: null, res: sseConsole.res });

    // A 点赞 3 次 + 上报观看心跳 45 秒
    await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/rooms/live-888/like',
      headers: { cookie: cookieA },
      payload: { count: 3 },
    });
    await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/rooms/live-888/heartbeat',
      headers: { cookie: cookieA },
      payload: { delta_seconds: 45 },
    });

    // 观众看到展示值（1*5+100=105, 3*10+200=230），后台统计始终看真实值（1在线, 3点赞, 45秒观看时长）
    const roomViewB = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/rooms/live-888',
      headers: { cookie: cookieB },
    });
    expect(roomViewB.json().room.display_online_count).toBe(105);
    expect(roomViewB.json().room.display_like_count).toBe(230);

    const statsRes = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/admin/rooms/${roomId}/stats`,
      headers: { cookie: superCookie },
    });
    expect(statsRes.json().summary.real_online_now).toBe(1);
    expect(statsRes.json().summary.real_like_count).toBe(3);
    expect(statsRes.json().viewers[0].total_watch_seconds).toBe(45);

    // A 发一条正常评论 + 一条带空格伪装的负面词评论（「你们就是 骗 子 公司」）
    const cleanMsg = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/rooms/live-888/messages',
      headers: { cookie: cookieA },
      payload: { content: '期待新功能演示！' },
    });
    expect(cleanMsg.statusCode).toBe(201);

    const toxicMsg = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/rooms/live-888/messages',
      headers: { cookie: cookieA },
      payload: { content: '你们就是 骗 子 公司' },
    });
    expect(toxicMsg.statusCode).toBe(201);

    // 自见屏蔽验证：A 自己能看到 2 条；B 只能看到 1 条；控场台看到 2 条且负面词那条标为 shadow_hidden + 命中词
    const listA = (await app.inject({ method: 'GET', url: '/v1/private-content/live/rooms/live-888', headers: { cookie: cookieA } })).json().messages;
    const listB = (await app.inject({ method: 'GET', url: '/v1/private-content/live/rooms/live-888', headers: { cookie: cookieB } })).json().messages;
    const consoleState = (await app.inject({ method: 'GET', url: `/v1/private-content/live/admin/rooms/${roomId}/console`, headers: { cookie: superCookie } })).json();
    expect(listA).toHaveLength(2);
    expect(listB).toHaveLength(1);
    expect(consoleState.messages).toHaveLength(2);
    expect(consoleState.messages[1].status).toBe('shadow_hidden');
    expect(consoleState.messages[1].matched_words).toContain('骗子');
    expect(sseConsole.chunks.join('')).toContain('shadow_hidden');

    // 拉黑并踢出 A（默认勾选 hide_history: true）
    const banRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/bans',
      headers: { cookie: superCookie },
      payload: {
        scope: 'room',
        room_id: roomId,
        viewer_user_id: viewerAId,
        viewer_username: 'demo-boss',
        viewer_display_name: '张总',
        ban_type: 'kick',
        hide_history: true,
        reason: '恶意刷屏',
      },
    });
    expect(banRes.statusCode).toBe(201);
    expect(banRes.json().hidden_message_count).toBe(2);
    expect(banRes.json().kicked_connections).toBe(1);
    // SSE 已下发 kicked 并断开连接
    expect(sseA.chunks.join('')).toContain('event: kicked');
    expect(sseA.isEnded()).toBe(true);
    // 仅禁言且取消勾选「隐藏历史评论」：保留历史评论、拦截新发言，解除禁言后可恢复发言
    const msgB1 = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/rooms/live-888/messages',
      headers: { cookie: cookieB },
      payload: { content: '这是一条正常的提问' },
    });
    expect(msgB1.statusCode).toBe(201);
    const viewerBId = loginB.json().viewer.viewer_user_id as string;

    const muteB = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/bans',
      headers: { cookie: superCookie },
      payload: {
        scope: 'room',
        room_id: roomId,
        viewer_user_id: viewerBId,
        viewer_username: 'demo-sales',
        viewer_display_name: '李明',
        ban_type: 'mute',
        hide_history: false,
        reason: '刷屏提醒',
      },
    });
    expect(muteB.statusCode).toBe(201);
    expect(muteB.json().hidden_message_count).toBe(0);
    // 历史评论仍可见
    const listBKeep = (await app.inject({ method: 'GET', url: '/v1/private-content/live/rooms/live-888', headers: { cookie: cookieB } })).json().messages;
    expect(listBKeep).toHaveLength(1);
    // 被禁言不能发新评论
    expect((await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/rooms/live-888/messages',
      headers: { cookie: cookieB },
      payload: { content: '我还能说话吗' },
    })).statusCode).toBe(403);
    // 解除禁言后恢复正常发言
    await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/admin/bans/${muteB.json().ban.id}/lift`,
      headers: { cookie: superCookie },
    });
    expect((await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/rooms/live-888/messages',
      headers: { cookie: cookieB },
      payload: { content: '解除禁言后继续学习！' },
    })).statusCode).toBe(201);
  });

  it('阿里云 OSS 视频直传凭证签发、核验登记与播放 302 跳转', async () => {
    const { app } = setup({ ossClient: createStubOssClient() });
    const superCookie = `${COOKIE_NAME}=${SUPER_TOKEN}`;

    const ticketRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/media/oss-ticket',
      headers: { cookie: superCookie },
      payload: { filename: 'keynote.mp4', size_bytes: 1024 * 1024 },
    });
    expect(ticketRes.statusCode).toBe(201);
    const mediaId = ticketRes.json().media_id as string;
    expect(ticketRes.json().upload.url).toBe('https://bucket.oss-cn-beijing.aliyuncs.com');

    const completeRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/media/oss-complete',
      headers: { cookie: superCookie },
      payload: { media_id: mediaId, duration_seconds: 1800 },
    });
    expect(completeRes.statusCode).toBe(201);
    expect(completeRes.json().media_url).toBe(`/v1/private-content/live/media/${mediaId}`);

    const playRes = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/media/${mediaId}`,
    });
    expect(playRes.statusCode).toBe(302);
    expect(playRes.headers.location).toContain('https://cdn.entlive.com/private-content/live/media/');
  });

  it('第二期真人实时推流：OBS 鉴权地址生成与重置、阿里云推流/断流/录制回调验签及 SSE 实时联动回放', async () => {
    const streamConfig: LiveStreamProviderConfig = {
      configured: true,
      pushDomain: 'push.entlive.com',
      pushAuthKey: 'push-secret-key',
      playDomain: 'play.entlive.com',
      playAuthKey: 'play-secret-key',
      playProtocol: 'https',
      defaultAppName: 'entlive-stream',
      authTtlSeconds: 7200,
      webhookSecret: 'cb-secret-2026',
    };
    const { app, hub } = setup({ streamConfig, ossClient: createStubOssClient(), allowDevAuth: false });
    const superCookie = `${COOKIE_NAME}=${SUPER_TOKEN}`;

    // 1. 新建真人实时推流场次（定时待推流）
    const roomRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
      payload: {
        room_code: 'rtmp-601',
        title: '真人实时互动宣讲',
        stream_mode: 'rtmp',
        auto_record_replay: true,
        status: 'scheduled',
        scheduled_start_at: '2026-12-28T10:30:00.000Z',
      },
    });
    expect(roomRes.statusCode).toBe(201);
    const roomId = roomRes.json().room.id as string;
    const initialStreamName = roomRes.json().room.stream_name as string;
    expect(initialStreamName).toMatch(/^live_rtmp-601_/);

    // 2. 获取 OBS 推流凭证（含 Type-A auth_key 签名）
    const cfgRes = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/admin/rooms/${roomId}/stream-config`,
      headers: { cookie: superCookie },
    });
    expect(cfgRes.statusCode).toBe(200);
    expect(cfgRes.json().credentials.obs_server).toBe('rtmp://push.entlive.com/entlive-stream');
    expect(cfgRes.json().credentials.obs_stream_key).toContain(`${initialStreamName}?auth_key=`);
    expect(cfgRes.json().credentials.flv_play_url).toContain(`https://play.entlive.com/entlive-stream/${initialStreamName}.flv?auth_key=`);
    expect(cfgRes.json().credentials.hls_play_url).toContain(`https://play.entlive.com/entlive-stream/${initialStreamName}.m3u8?auth_key=`);

    // 生产模式（allowDevAuth=false）严禁调用本地模拟推流
    expect((await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/admin/rooms/${roomId}/stream-simulate`,
      headers: { cookie: superCookie },
      payload: { action: 'publish' },
    })).statusCode).toBe(403);

    // 3. 超管重置推流密钥
    const rotRes = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/admin/rooms/${roomId}/stream-key/rotate`,
      headers: { cookie: superCookie },
    });
    expect(rotRes.statusCode).toBe(200);
    const streamName = rotRes.json().credentials.stream_name as string;
    expect(streamName).not.toBe(initialStreamName);

    // 4. 挂接一个等待中的观众 SSE 连接
    const viewerSse = createMockSseResponse();
    hub.addClient({ id: 'rtmp-viewer-1', roomId, kind: 'viewer', viewerUserId: 'backend-1001', res: viewerSse.res });

    // 错误签名回调必须被 403 拦截
    const badCb = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/webhooks/aliyun/push?action=publish&id=${streamName}&t=1700000000&sign=wrong`,
    });
    expect(badCb.statusCode).toBe(403);

    // 5. 合法阿里云 publish 回调 -> 自动开播 + 广播 FLV/HLS 播流地址给观众
    const ts = '1798452000';
    const validSign = createHash('md5').update(`cb-secret-2026|${ts}`).digest('hex');
    const pubRes = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/webhooks/aliyun/push?action=publish&id=${streamName}&t=${ts}&sign=${validSign}`,
    });
    expect(pubRes.statusCode).toBe(200);
    expect(pubRes.json().push_status).toBe('pushing');
    expect(viewerSse.chunks.join('')).toContain('"effective_status":"live"');
    expect(viewerSse.chunks.join('')).toContain('.flv?auth_key=');

    // 6. 合法 publish_done（未传 end_room）-> push_status=interrupted（断流重连态，不结束房间）
    const dropRes = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/webhooks/aliyun/push?action=publish_done&id=${streamName}&t=${ts}&sign=${validSign}`,
    });
    expect(dropRes.statusCode).toBe(200);
    expect(dropRes.json().push_status).toBe('interrupted');

    // 7. 结束推流（end_room=1）+ 阿里云录制完成回调 -> 自动登记 OSS 资产并开启回放
    const endRes = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/webhooks/aliyun/push?action=publish_done&id=${streamName}&end_room=1&t=${ts}&sign=${validSign}`,
    });
    expect(endRes.statusCode).toBe(200);
    expect(endRes.json().push_status).toBe('ended');

    const recRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/webhooks/aliyun/record',
      headers: { 'x-live-webhook-secret': 'cb-secret-2026' },
      payload: {
        stream: streamName,
        uri: 'live-recordings/entlive-stream/rtmp-601.mp4',
        duration: 2400,
      },
    });
    expect(recRes.statusCode).toBe(200);
    expect(recRes.json().replay_enabled).toBe(true);
    expect(recRes.json().video_url).toMatch(/^\/v1\/private-content\/live\/media\//);

    // 验证事件日志已记录 publish / publish_done / record_ready
    const afterCfg = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/admin/rooms/${roomId}/stream-config`,
      headers: { cookie: superCookie },
    });
    expect(afterCfg.json().events.length).toBeGreaterThanOrEqual(4);
  });

  it('电脑录屏开播台：特邀讲师单场专属链接鉴权/隔离/作废 + 本机 WebRTC SSE 信令双向转发', async () => {
    const { app, hub } = setup({ allowDevAuth: true });
    const superCookie = `${COOKIE_NAME}=${SUPER_TOKEN}`;

    const r1 = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
      payload: {
        room_code: 'studio-701',
        title: '电脑录屏演示专场',
        stream_mode: 'rtmp',
        status: 'scheduled',
        scheduled_start_at: '2026-12-28T11:00:00.000Z',
      },
    });
    const r2 = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
      payload: {
        room_code: 'studio-702',
        title: '另一场直播',
        stream_mode: 'rtmp',
        status: 'scheduled',
        scheduled_start_at: '2026-12-28T12:00:00.000Z',
      },
    });
    const room1Id = r1.json().room.id as string;

    // 1. 生成单场特邀讲师开播令牌
    const tokenRes = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/admin/rooms/${room1Id}/studio-tokens`,
      headers: { cookie: superCookie },
      payload: { label: '特邀讲师-张博士', speaker_name: '张博士', ttl_hours: 6 },
    });
    expect(tokenRes.statusCode).toBe(201);
    const rawToken = tokenRes.json().studio_token as string;
    const tokenId = tokenRes.json().token_info.id as string;
    expect(rawToken).toMatch(/^livest_/);

    // 2. 特邀讲师可进入本场开播台并开播发言，但严禁跨场次或进管理后台
    const guestSession = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/studio/studio-701/session',
      headers: { 'x-live-studio-token': rawToken },
    });
    expect(guestSession.statusCode).toBe(200);
    expect(guestSession.json().actor.kind).toBe('guest');
    expect(guestSession.json().actor.display_name).toBe('张博士');
    expect(guestSession.json().transport_mode).toBe('local_webrtc');

    expect((await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/studio/studio-702/session',
      headers: { 'x-live-studio-token': rawToken },
    })).statusCode).toBe(401);

    expect((await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/admin/rooms',
      headers: { 'x-live-studio-token': rawToken },
    })).statusCode).toBe(401);

    // 3. 观众先登录，再挂接 Studio/Viewer SSE 通道验证开播通知与本机 WebRTC 双向信令转发
    const viewerLogin = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-boss', password: 'Password123!' },
    });
    const viewerCookie = extractCookie(viewerLogin.headers['set-cookie'], 'live_live_viewer');

    const studioSse = createMockSseResponse();
    const viewerSse = createMockSseResponse();
    hub.addClient({ id: 'studio-client-1', roomId: room1Id, kind: 'studio', viewerUserId: null, res: studioSse.res });
    hub.addClient({ id: 'viewer-client-9', roomId: room1Id, kind: 'viewer', viewerUserId: 'backend-1001', res: viewerSse.res });

    const startRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/studio/studio-701/state',
      headers: { 'x-live-studio-token': rawToken },
      payload: { action: 'start', transport: 'local_webrtc' },
    });
    expect(startRes.statusCode).toBe(200);
    expect(startRes.json().room.effective_status).toBe('live');
    expect(viewerSse.chunks.join('')).toContain('event: studio_live_ready');

    // 观众请求 WebRTC join -> 转发到 Studio SSE
    const joinRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/rooms/studio-701/webrtc/join',
      headers: { cookie: viewerCookie },
      payload: { viewer_client_id: 'viewer-client-9' },
    });
    expect(joinRes.statusCode).toBe(200);
    expect(joinRes.json().studio_notified).toBe(true);
    expect(studioSse.chunks.join('')).toContain('event: rtc_viewer_join');

    // Studio 发 offer -> 精准到达 viewer-client-9
    const offerRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/studio/studio-701/webrtc/signal',
      headers: { 'x-live-studio-token': rawToken },
      payload: { viewer_client_id: 'viewer-client-9', signal_type: 'offer', payload: { sdp: 'fake-offer' } },
    });
    expect(offerRes.statusCode).toBe(200);
    expect(offerRes.json().delivered).toBe(true);
    expect(viewerSse.chunks.join('')).toContain('fake-offer');

    // 观众回传 answer -> 到达 Studio SSE
    const answerRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/rooms/studio-701/webrtc/signal',
      headers: { cookie: viewerCookie },
      payload: { viewer_client_id: 'viewer-client-9', signal_type: 'answer', payload: { sdp: 'fake-answer' } },
    });
    expect(answerRes.statusCode).toBe(200);
    expect(studioSse.chunks.join('')).toContain('fake-answer');

    // 3.5 验证延迟推流设置与缓冲区紧急清空
    const delayRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/studio/studio-701/delay',
      headers: { 'x-live-studio-token': rawToken },
      payload: { push_delay_seconds: 10 },
    });
    expect(delayRes.statusCode).toBe(200);
    expect(delayRes.json().push_delay_seconds).toBe(10);

    // 推送初始化分片(seq=0) + 2个媒体分片(seq=1,2)，媒体分片应进入 10 秒延迟缓冲队列
    const initBuf = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02]);
    await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/studio/studio-701/live-chunk?seq=0',
      headers: { 'x-live-studio-token': rawToken, 'content-type': 'application/octet-stream' },
      payload: initBuf,
    });
    await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/studio/studio-701/live-chunk?seq=1',
      headers: { 'x-live-studio-token': rawToken, 'content-type': 'application/octet-stream' },
      payload: Buffer.from([0xaa, 0xbb]),
    });
    await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/studio/studio-701/live-chunk?seq=2',
      headers: { 'x-live-studio-token': rawToken, 'content-type': 'application/octet-stream' },
      payload: Buffer.from([0xcc, 0xdd]),
    });
    expect(hub.getRelayInfo(room1Id).bufferedCount).toBe(2);

    const purgeRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/studio/studio-701/purge-delay',
      headers: { 'x-live-studio-token': rawToken },
    });
    expect(purgeRes.statusCode).toBe(200);
    expect(purgeRes.json().dropped_chunks).toBe(2);
    expect(hub.getRelayInfo(room1Id).bufferedCount).toBe(0);

    // 4. 作废特邀讲师令牌后立即失效
    const revokeRes = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/admin/rooms/${room1Id}/studio-tokens/${tokenId}/revoke`,
      headers: { cookie: superCookie },
    });
    expect(revokeRes.statusCode).toBe(200);
    expect((await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/studio/studio-701/session',
      headers: { 'x-live-studio-token': rawToken },
    })).statusCode).toBe(401);
  });

  it('大厅管理入口权限隔离：普通观众隐藏入口，平台超管与场控助教按服务端会话返回对应入口', async () => {
    const { app } = setup();
    const superCookie = `${COOKIE_NAME}=${SUPER_TOKEN}`;

    // 1. 普通观众登录，访问大厅时 admin_entry 必须为 null
    const viewerLogin = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-partner', password: 'Password123!' },
    });
    expect(viewerLogin.statusCode).toBe(200);
    const viewerCookie = extractCookie(viewerLogin.headers['set-cookie'], 'live_live_viewer');

    const viewerLobby = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/lobby',
      headers: { cookie: viewerCookie },
    });
    expect(viewerLobby.statusCode).toBe(200);
    expect(viewerLobby.json().admin_entry).toBeNull();

    // 2. 伪造无效场控 cookie 仍返回 null
    const forgedLobby = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/lobby',
      headers: { cookie: `${viewerCookie}; live_live_operator=liveop_invalidtoken0000000000000000000000` },
    });
    expect(forgedLobby.statusCode).toBe(200);
    expect(forgedLobby.json().admin_entry).toBeNull();

    // 3. 同时持有平台超管会话时返回管理后台入口
    const superLobby = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/lobby',
      headers: { cookie: `${viewerCookie}; ${superCookie}` },
    });
    expect(superLobby.statusCode).toBe(200);
    expect(superLobby.json().admin_entry).toEqual({
      role: 'super',
      label: '管理后台',
      path: '/admin/rooms',
    });

    // 4. 创建场控/助教账号并登录，访问大厅时返回控场台入口
    const createOp = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/operators',
      headers: { cookie: superCookie },
      payload: { username: 'op-lobby', password: 'OpPassword123!', display_name: '值班助教', badge_label: '助教' },
    });
    expect(createOp.statusCode).toBe(201);

    const opLogin = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/operator/login',
      payload: { username: 'op-lobby', password: 'OpPassword123!' },
    });
    expect(opLogin.statusCode).toBe(200);
    const opCookie = extractCookie(opLogin.headers['set-cookie'], 'live_live_operator');

    const opLobby = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/lobby',
      headers: { cookie: `${viewerCookie}; ${opCookie}` },
    });
    expect(opLobby.statusCode).toBe(200);
    expect(opLobby.json().admin_entry).toEqual({
      role: 'operator',
      label: '控场台',
      path: '/admin/console',
    });
  });

  it('公司内部主账号免二次登录直通超管后台，内部子账号与其他客户主账号严格隔离', async () => {
    const { app } = setup({
      superAccountConfig: {
        companyIds: ['1001'],
        usernames: [],
      },
    });

    // 1. 星火直播主账号（companyId=1001, accountType=main）登录观众端即可见「管理后台」并直接调用超管接口
    const bossLogin = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-boss', password: 'Password123!' },
    });
    expect(bossLogin.statusCode).toBe(200);
    const bossCookie = extractCookie(bossLogin.headers['set-cookie'], 'live_live_viewer');

    const bossLobby = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/lobby',
      headers: { cookie: bossCookie },
    });
    expect(bossLobby.statusCode).toBe(200);
    expect(bossLobby.json().admin_entry).toEqual({
      role: 'super',
      label: '管理后台',
      path: '/admin/rooms',
    });

    const bossMe = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/admin/me',
      headers: { cookie: bossCookie },
    });
    expect(bossMe.statusCode).toBe(200);
    expect(bossMe.json().actor.role).toBe('super');
    expect(bossMe.json().actor.username).toBe('demo-boss');

    const bossRooms = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: bossCookie },
    });
    expect(bossRooms.statusCode).toBe(200);

    // 2. 星火直播子账号（companyId=1001, accountType=sub）默认仅观看，不可见管理后台且无权访问超管接口
    const salesLogin = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-sales', password: 'Password123!' },
    });
    const salesCookie = extractCookie(salesLogin.headers['set-cookie'], 'live_live_viewer');

    const salesLobby = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/lobby',
      headers: { cookie: salesCookie },
    });
    expect(salesLobby.json().admin_entry).toBeNull();
    expect((await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/admin/me',
      headers: { cookie: salesCookie },
    })).statusCode).toBe(401);
    expect((await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: salesCookie },
    })).statusCode).toBe(401);

    // 3. 其他客户企业主账号（companyId=9001, accountType=main）绝对看不到也进不去后台
    const partnerLogin = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-partner', password: 'Password123!' },
    });
    const partnerCookie = extractCookie(partnerLogin.headers['set-cookie'], 'live_live_viewer');
    expect((await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/lobby',
      headers: { cookie: partnerCookie },
    })).json().admin_entry).toBeNull();
    expect((await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: partnerCookie },
    })).statusCode).toBe(401);

    // 4. 星火直播主账号从后台点击退出时，同步注销其会话并返回 viewer_logged_out: true
    const bossLogout = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/logout',
      headers: { cookie: bossCookie },
    });
    expect(bossLogout.statusCode).toBe(200);
    expect(bossLogout.json().viewer_logged_out).toBe(true);
    expect((await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/admin/me',
      headers: { cookie: bossCookie },
    })).statusCode).toBe(401);
  });

  it('超管下拉读取企业内账号并免密授权子账号为场控，子账号自动直通控场台且停用后立即失效', async () => {
    const { app } = setup({
      superAccountConfig: {
        companyIds: ['1001'],
        usernames: [],
      },
    });

    // 1. 星火直播主账号登录，读取企业内所有账号
    const bossLogin = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-boss', password: 'Password123!' },
    });
    const bossCookie = extractCookie(bossLogin.headers['set-cookie'], 'live_live_viewer');

    const accRes = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/admin/company-accounts',
      headers: { cookie: bossCookie },
    });
    expect(accRes.statusCode).toBe(200);
    const accounts = accRes.json().accounts as Array<{
      username: string;
      is_super: boolean;
      already_operator: boolean;
    }>;
    expect(accounts.find((a) => a.username === 'demo-boss')?.is_super).toBe(true);
    expect(accounts.find((a) => a.username === 'demo-sales')).toMatchObject({
      username: 'demo-sales',
      is_super: false,
      already_operator: false,
    });

    // 2. 免密授权 demo-sales 为助教场控
    const grantRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/operators',
      headers: { cookie: bossCookie },
      payload: {
        username: 'demo-sales',
        display_name: '李明（官方助教）',
        badge_label: '助教',
      },
    });
    expect(grantRes.statusCode).toBe(201);
    const opId = grantRes.json().operator.id as string;

    // 3. demo-sales 用普通系统账号登录后，大厅直接显示「控场台」，可访问 /admin/me（operator），但无权访问超管专属接口（403）
    const salesLogin = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-sales', password: 'Password123!' },
    });
    const salesCookie = extractCookie(salesLogin.headers['set-cookie'], 'live_live_viewer');

    const salesLobby = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/lobby',
      headers: { cookie: salesCookie },
    });
    expect(salesLobby.json().admin_entry).toEqual({
      role: 'operator',
      label: '控场台',
      path: '/admin/console',
    });

    const salesMe = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/admin/me',
      headers: { cookie: salesCookie },
    });
    expect(salesMe.statusCode).toBe(200);
    expect(salesMe.json().actor.role).toBe('operator');

    expect((await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/admin/operators',
      headers: { cookie: salesCookie },
    })).statusCode).toBe(403);

    // 4. 超管停用授权后，demo-sales 立即失去控场台入口
    const disableRes = await app.inject({
      method: 'PUT',
      url: `/v1/private-content/live/admin/operators/${opId}`,
      headers: { cookie: bossCookie },
      payload: { active: false },
    });
    expect(disableRes.statusCode).toBe(200);
    expect((await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/lobby',
      headers: { cookie: salesCookie },
    })).json().admin_entry).toBeNull();
    expect((await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/admin/me',
      headers: { cookie: salesCookie },
    })).statusCode).toBe(401);
  });

  it('网页录屏单路转推阿里云 RTMP 桥接器：H.264 零重编直通、鉴权脱敏与开播/切屏/停播全生命周期', async () => {
    // 1. 校验 FFmpeg 参数策略与 auth_key 脱敏
    const h264Args = buildRtmpBridgeFfmpegArgs(
      'video/webm;codecs=h264,opus',
      'rtmp://push.example-live.com/entlive-stream/live_10086?auth_key=1798500000-abc-0-deadbeef',
    );
    expect(h264Args).toContain('-c:v');
    expect(h264Args[h264Args.indexOf('-c:v') + 1]).toBe('copy');
    expect(h264Args).toContain('flv');

    const vp9Args = buildRtmpBridgeFfmpegArgs(
      'video/webm;codecs=vp9,opus',
      'rtmp://push.example-live.com/entlive-stream/live_10086?auth_key=secret',
    );
    expect(vp9Args[vp9Args.indexOf('-c:v') + 1]).toBe('libx264');
    expect(sanitizeRtmpUrl('rtmp://push.example-live.com/entlive-stream/s1?auth_key=topsecret123&x=1')).toBe(
      'rtmp://push.example-live.com/entlive-stream/s1?auth_key=***&x=1',
    );

    // 2. 使用 mock spawn 验证完整写入与优雅关闭
    const spawned: Array<{ cmd: string; args: string[]; written: Buffer[]; ended: boolean }> = [];
    const bridge = new LiveRtmpBridge({
      ffmpegPath: '/usr/bin/ffmpeg',
      idleTimeoutMs: 30_000,
      spawnImpl: ((cmd: string, args: readonly string[]) => {
        const stdin = new PassThrough();
        const stderr = new PassThrough();
        const proc = new EventEmitter() as unknown as import('node:child_process').ChildProcess;
        const record = { cmd, args: [...args], written: [] as Buffer[], ended: false };
        stdin.on('data', (chunk: Buffer) => record.written.push(Buffer.from(chunk)));
        stdin.on('finish', () => {
          record.ended = true;
          proc.emit('close', 0, null);
        });
        Object.assign(proc, {
          pid: 9999,
          stdin,
          stderr,
          killed: false,
          exitCode: null,
          kill: () => true,
        });
        spawned.push(record);
        return proc;
      }) as typeof import('node:child_process').spawn,
    });

    const hub = new LiveRoomHub(0);
    const rtmpTarget = 'rtmp://push.example-live.com/entlive-stream/live_901?auth_key=secret-key';
    const forwarder = {
      start: (mime: string, init: Buffer | null) => {
        bridge.start('room-901', rtmpTarget, mime, init);
      },
      write: (chunk: Buffer) => {
        bridge.writeChunk('room-901', chunk);
      },
      stop: () => {
        bridge.stop('room-901');
      },
    };

    const initChunk = Buffer.from('WEBM-HEADER');
    const mediaChunk = Buffer.from('VIDEO-FRAME-1');
    hub.pushRelayChunk('room-901', 0, 'video/webm;codecs=h264,opus', initChunk, 0, forwarder);
    expect(spawned.length).toBe(0); // 仅收到头时等待首帧媒体分片

    hub.pushRelayChunk('room-901', 1, 'video/webm;codecs=h264,opus', mediaChunk, 0, forwarder);
    expect(spawned.length).toBe(1);
    expect(bridge.isActive('room-901')).toBe(true);
    expect(Buffer.concat(spawned[0]!.written).toString('utf8')).toBe('WEBM-HEADERVIDEO-FRAME-1');

    // 停播清理后 FFmpeg stdin 应优雅关闭并释放会话
    hub.clearRelay('room-901');
    await new Promise((r) => setTimeout(r, 20));
    expect(spawned[0]!.ended).toBe(true);
    expect(bridge.isActive('room-901')).toBe(false);
    bridge.closeAll();
    hub.stop();
  });

  it('单设备顶号机制：同账号新设备登录立即作废旧会话并推送 SSE 下线，演示账号豁免允许多人同看', async () => {
    const { app, hub } = setup({ allowDevAuth: true });

    // 1. 正式账号在设备 A 登录并挂接直播间 SSE
    const loginA = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-boss', password: 'Password123!' },
    });
    expect(loginA.statusCode).toBe(200);
    const cookieA = extractCookie(loginA.headers['set-cookie'], 'live_live_viewer');
    const sseA = createMockSseResponse();
    hub.addClient({
      id: 'viewer-a-sse',
      roomId: 'room-kick-test',
      kind: 'viewer',
      viewerUserId: 'backend-1001',
      res: sseA.res,
    });

    // 确认设备 A 当前有效
    const meA1 = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/auth/me',
      headers: { cookie: cookieA },
    });
    expect(meA1.statusCode).toBe(200);

    // 2. 同账号在设备 B 登录 -> 自动顶掉设备 A（SSE 实时踢出 + 旧会话返回 LIVE_SESSION_KICKED）
    const loginB = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-boss', password: 'Password123!' },
    });
    expect(loginB.statusCode).toBe(200);
    const cookieB = extractCookie(loginB.headers['set-cookie'], 'live_live_viewer');

    expect(sseA.chunks.join('')).toContain('event: kicked');
    expect(sseA.chunks.join('')).toContain('LIVE_SESSION_KICKED');
    expect(sseA.chunks.join('')).toContain('该账号已在另一台设备登录，当前设备已下线，请重新登录');

    const meA2 = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/auth/me',
      headers: { cookie: cookieA },
    });
    expect(meA2.statusCode).toBe(401);
    expect(meA2.json().error.code).toBe('LIVE_SESSION_KICKED');
    expect(meA2.json().error.message).toBe('该账号已在另一台设备登录，当前设备已下线，请重新登录');

    // 设备 B 正常在线
    const meB = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/auth/me',
      headers: { cookie: cookieB },
    });
    expect(meB.statusCode).toBe(200);

    // 3. 演示账号（demo）豁免：多设备同时登录互不顶号
    const demoA = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-sandbox', password: 'Password123!' },
    });
    const demoB = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-sandbox', password: 'Password123!' },
    });
    const demoCookieA = extractCookie(demoA.headers['set-cookie'], 'live_live_viewer');
    const demoCookieB = extractCookie(demoB.headers['set-cookie'], 'live_live_viewer');
    expect((await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/auth/me',
      headers: { cookie: demoCookieA },
    })).statusCode).toBe(200);
    expect((await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/auth/me',
      headers: { cookie: demoCookieB },
    })).statusCode).toBe(200);
  });

  it('演播室开播可选择不录制回放：关闭 auto_record_replay 且忽略阿里云录制回调', async () => {
    const { app } = setup({
      streamConfig: {
        configured: true,
        pushDomain: 'push.example-live.com',
        playDomain: 'play.example-live.com',
        pushAuthKey: 'push-secret-key',
        playAuthKey: 'play-secret-key',
        webhookSecret: '',
        defaultAppName: 'entlive-stream',
        authTtlSeconds: 7200,
      },
    });
    const superCookie = `${COOKIE_NAME}=${SUPER_TOKEN}`;

    const created = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
      payload: {
        title: '不录制开播测试',
        speaker_name: '主讲人',
        stream_mode: 'rtmp',
        auto_record_replay: true,
        scheduled_start_at: '2026-12-29T12:00:00.000Z',
      },
    });
    expect(created.statusCode).toBe(201);
    const room = created.json().room as { id: string; room_code: string; stream_name: string };

    // 1. 演播室选择「不录制回放」开播
    const started = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/studio/${room.room_code}/state`,
      headers: { cookie: superCookie },
      payload: {
        action: 'start',
        transport: 'aliyun_rtmp_bridge',
        record_enabled: false,
      },
    });
    expect(started.statusCode).toBe(200);
    expect(started.json().room.auto_record_replay).toBe(false);

    // 2. 结束直播后即使阿里云回调抵达，也不挂接回放地址、不开放回放
    await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/studio/${room.room_code}/state`,
      headers: { cookie: superCookie },
      payload: { action: 'end', transport: 'aliyun_rtmp_bridge' },
    });

    const recordCb = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/webhooks/aliyun/record',
      payload: {
        stream: room.stream_name,
        uri: 'record/entlive-stream/test-skip.mp4',
        duration: 120,
      },
    });
    expect(recordCb.statusCode).toBe(200);
    expect(recordCb.json().skipped).toBe(true);
    expect(recordCb.json().replay_enabled).toBe(false);
  });

  it('房间级开播互斥锁：他人正在直播时拦截第二个账号开播与推流，平台超管可强制接管', async () => {
    const { app } = setup();
    const superCookie = `${COOKIE_NAME}=${SUPER_TOKEN}`;

    // 1. 创建场次和两个场控账号
    const created = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
      payload: {
        title: '互斥锁测试场次',
        speaker_name: '主讲人',
        stream_mode: 'rtmp',
        scheduled_start_at: '2026-12-30T10:00:00.000Z',
      },
    });
    expect(created.statusCode).toBe(201);
    const room = created.json().room as { id: string; room_code: string };

    await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/operators',
      headers: { cookie: superCookie },
      payload: { username: 'host-a', password: 'Password123!', display_name: '主播A', badge_label: '主持人' },
    });
    await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/operators',
      headers: { cookie: superCookie },
      payload: { username: 'host-b', password: 'Password123!', display_name: '主播B', badge_label: '助教' },
    });

    const loginA = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/operator/login',
      payload: { username: 'host-a', password: 'Password123!' },
    });
    const loginB = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/operator/login',
      payload: { username: 'host-b', password: 'Password123!' },
    });
    const cookieA = extractCookie(loginA.headers['set-cookie'], 'live_live_operator');
    const cookieB = extractCookie(loginB.headers['set-cookie'], 'live_live_operator');

    // 2. 主播 A 正常开播
    const startA = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/studio/${room.room_code}/state`,
      headers: { cookie: cookieA },
      payload: { action: 'start', transport: 'local_webrtc', studio_session_id: 'sess-a' },
    });
    expect(startA.statusCode).toBe(200);
    expect(startA.json().room.active_broadcaster.display_name).toBe('主播A');

    // 3. 主播 B 查询演播室会话显示被占用，直接点开播被 409 拦截，尝试强行接管被 403 拦截，尝试结束也被 409 拦截
    const sessB = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/studio/${room.room_code}/session`,
      headers: { cookie: cookieB },
    });
    expect(sessB.statusCode).toBe(200);
    expect(sessB.json().is_locked_by_other).toBe(true);
    expect(sessB.json().can_force_takeover).toBe(false);

    const startB = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/studio/${room.room_code}/state`,
      headers: { cookie: cookieB },
      payload: { action: 'start', transport: 'local_webrtc', studio_session_id: 'sess-b' },
    });
    expect(startB.statusCode).toBe(409);
    expect(startB.json().error.code).toBe('LIVE_ROOM_BUSY');

    const forceB = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/studio/${room.room_code}/state`,
      headers: { cookie: cookieB },
      payload: { action: 'start', transport: 'local_webrtc', studio_session_id: 'sess-b', force_takeover: true },
    });
    expect(forceB.statusCode).toBe(403);

    const endB = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/studio/${room.room_code}/state`,
      headers: { cookie: cookieB },
      payload: { action: 'end', transport: 'local_webrtc', studio_session_id: 'sess-b' },
    });
    expect(endB.statusCode).toBe(409);

    // 4. 平台超管可强制接管，接管后旧会话 sess-a 的分片推送被 409 拒绝
    const takeoverSuper = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/studio/${room.room_code}/state`,
      headers: { cookie: superCookie },
      payload: { action: 'start', transport: 'local_webrtc', studio_session_id: 'sess-super', force_takeover: true },
    });
    expect(takeoverSuper.statusCode).toBe(200);
    expect(takeoverSuper.json().room.active_broadcaster.display_name).toBe('平台超管');

    const staleChunk = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/studio/${room.room_code}/live-chunk?seq=1&session_id=sess-a`,
      headers: { cookie: cookieA, 'content-type': 'application/octet-stream' },
      payload: Buffer.from([1, 2, 3, 4]),
    });
    expect(staleChunk.statusCode).toBe(409);
    expect(staleChunk.json().error.code).toBe('LIVE_STUDIO_TAKEN_OVER');

    // 5. 平台超管结束直播后锁释放，主播 B 现在可以正常开播
    const endSuper = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/studio/${room.room_code}/state`,
      headers: { cookie: superCookie },
      payload: { action: 'end', transport: 'local_webrtc', studio_session_id: 'sess-super' },
    });
    expect(endSuper.statusCode).toBe(200);
    expect(endSuper.json().room.active_broadcaster).toBeNull();

    const startBAfter = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/studio/${room.room_code}/state`,
      headers: { cookie: cookieB },
      payload: { action: 'start', transport: 'local_webrtc', studio_session_id: 'sess-b2' },
    });
    expect(startBAfter.statusCode).toBe(200);
    expect(startBAfter.json().room.active_broadcaster.display_name).toBe('主播B');
  });

  it('断流自动收尾：主播意外断开超过 20 秒先切信号中断，超过 3 分钟未重连自动变为已结束', async () => {
    const nowRef = { current: new Date('2026-12-30T10:00:00.000Z') };
    const { app } = setup({ nowRef });
    const superCookie = `${COOKIE_NAME}=${SUPER_TOKEN}`;

    const created = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
      payload: {
        title: '断流自动收尾测试',
        speaker_name: '主讲人',
        stream_mode: 'rtmp',
        scheduled_start_at: '2026-12-30T10:00:00.000Z',
      },
    });
    const room = created.json().room as { id: string; room_code: string };

    await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/studio/${room.room_code}/state`,
      headers: { cookie: superCookie },
      payload: { action: 'start', transport: 'local_webrtc', studio_session_id: 'sess-drop' },
    });

    // 1. 推进 25 秒（无分片且无 SSE）：自动进入「信号中断」
    nowRef.current = new Date('2026-12-30T10:00:25.000Z');
    const list1 = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
    });
    const r1 = (list1.json().rooms as Array<{ id: string; status: string; push_status: string; effective_status: string }>).find((r) => r.id === room.id)!;
    expect(r1.status).toBe('live');
    expect(r1.push_status).toBe('interrupted');
    expect(r1.effective_status).toBe('live');

    // 2. 再推进 3 分 05 秒仍未重连：自动结束，状态落盘为 ended
    nowRef.current = new Date('2026-12-30T10:03:30.000Z');
    const list2 = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
    });
    const r2 = (list2.json().rooms as Array<{ id: string; status: string; push_status: string; effective_status: string; active_broadcaster: unknown }>).find((r) => r.id === room.id)!;
    expect(r2.status).toBe('ended');
    expect(r2.push_status).toBe('ended');
    expect(r2.effective_status).toBe('ended');
    expect(r2.active_broadcaster).toBeNull();
  });

  it('消息头像字段透传：观众消息默认返回 null，控场/暖场传入自定义头像 URL 后公屏与控场接口均完整返回', async () => {
    const { app } = setup();
    const superCookie = `${COOKIE_NAME}=${SUPER_TOKEN}`;

    const created = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
      payload: {
        room_code: 'avatar-801',
        title: '评论区头像透传测试',
        stream_mode: 'rtmp',
        status: 'live',
        scheduled_start_at: '2026-12-30T10:00:00.000Z',
      },
    });
    expect(created.statusCode).toBe(201);
    const room = created.json().room as { id: string; room_code: string };

    const viewerLogin = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-boss', password: 'Password123!' },
    });
    expect(viewerLogin.statusCode).toBe(200);
    expect(viewerLogin.json().viewer.avatar_url).toBeNull();
    const viewerCookie = extractCookie(viewerLogin.headers['set-cookie'], 'live_live_viewer');

    const viewerSend = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/rooms/${room.room_code}/messages`,
      headers: { cookie: viewerCookie },
      payload: { content: '普通观众测试发言' },
    });
    expect(viewerSend.statusCode).toBe(201);
    expect(viewerSend.json().message.sender_avatar_url).toBeNull();

    const avatarUrl = 'https://cdn.example-live.com/avatars/warmup-01.png';
    const warmupSend = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/admin/rooms/${room.id}/messages`,
      headers: { cookie: superCookie },
      payload: {
        mode: 'warmup',
        nickname: '陈总',
        content: '干货满满，已收藏！',
        sender_avatar_url: avatarUrl,
      },
    });
    expect(warmupSend.statusCode).toBe(201);
    expect(warmupSend.json().message.sender_avatar_url).toBe(avatarUrl);

    const roomDetail = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/rooms/${room.room_code}`,
      headers: { cookie: viewerCookie },
    });
    expect(roomDetail.statusCode).toBe(200);
    const msgs = roomDetail.json().messages as Array<{ content: string; sender_avatar_url: string | null }>;
    expect(msgs.find((m) => m.content === '普通观众测试发言')?.sender_avatar_url).toBeNull();
    expect(msgs.find((m) => m.content === '干货满满，已收藏！')?.sender_avatar_url).toBe(avatarUrl);
  });

  it('二期 AI 语义屏蔽（全部自见屏蔽）+ 判定理由 + 控场台一键误判放行 + AI 审核配置读写', async () => {
    const mockAiService: LiveAiService = {
      enabled: true,
      moderationModel: 'qwen3.8-flash',
      warmupModel: 'qwen3.8-flash',
      scriptModel: 'qwen3.6-plus',
      pickWarmupPersona: () => ({ nickname: '杭州林总', avatarUrl: 'data:image/svg+xml;utf8,mock', persona: '积极共鸣型' }),
      async moderateComment({ content }) {
        if (content.includes('看着像提前录的') || content.includes('没啥干货')) {
          return { blocked: true, reason: '阴阳怪气质疑直播真实性' };
        }
        return { blocked: false, reason: null };
      },
      async generateRealtimeWarmup() {
        return null;
      },
      async generateRecordedWarmupScripts() {
        return { scripts: [], transcriptExcerpt: '' };
      },
    };

    const { app, hub } = setup({ aiService: mockAiService });
    const superCookie = `${COOKIE_NAME}=${SUPER_TOKEN}`;

    // 1. 读写全局 AI 语义审核配置
    const cfgRes = await app.inject({
      method: 'PUT',
      url: '/v1/private-content/live/admin/site',
      headers: { cookie: superCookie },
      payload: {
        ai_moderation_enabled: true,
        ai_moderation_level: 'strict',
        ai_moderation_rules: '禁止质疑真假或讨论竞品',
      },
    });
    expect(cfgRes.statusCode).toBe(200);
    expect(cfgRes.json().ai_moderation_enabled).toBe(true);
    expect(cfgRes.json().ai_moderation_level).toBe('strict');
    expect(cfgRes.json().ai_moderation_rules).toBe('禁止质疑真假或讨论竞品');
    expect(cfgRes.json().ai_moderation_model).toBe('qwen3.8-flash');

    const created = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
      payload: {
        room_code: 'ai-mod-901',
        title: '二期 AI 语义审核测试',
        stream_mode: 'rtmp',
        status: 'live',
        scheduled_start_at: '2026-12-30T10:00:00.000Z',
      },
    });
    const room = created.json().room as { id: string; room_code: string };

    // 两个观众登录
    const loginA = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-boss', password: 'Password123!' },
    });
    const cookieA = extractCookie(loginA.headers['set-cookie'], 'live_live_viewer');
    const loginB = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/login',
      payload: { username: 'demo-sales', password: 'Password123!' },
    });
    const cookieB = extractCookie(loginB.headers['set-cookie'], 'live_live_viewer');

    const viewerBSse = createMockSseResponse();
    hub.addClient({ id: 'vb-1', roomId: room.id, kind: 'viewer', viewerUserId: 'backend-7812', res: viewerBSse.res });

    // 2. 观众 A 发一条不含敏感词但被 AI 判负面的评论 -> 自见屏蔽，观众 B 不可见
    const badRes = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/rooms/${room.room_code}/messages`,
      headers: { cookie: cookieA },
      payload: { content: '这画面看着像提前录的吧' },
    });
    expect(badRes.statusCode).toBe(201);
    const badMsgId = badRes.json().message.id as string;
    expect(viewerBSse.chunks.join('')).not.toContain('看着像提前录的');

    // 观众 B 拉历史消息看不到，控场台可以看到且带 AI 判定理由
    const detailB = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/rooms/${room.room_code}`,
      headers: { cookie: cookieB },
    });
    expect((detailB.json().messages as Array<{ id: string }>).some((m) => m.id === badMsgId)).toBe(false);

    const consoleRes = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/admin/rooms/${room.id}/console`,
      headers: { cookie: superCookie },
    });
    const consoleMsg = (consoleRes.json().messages as Array<{
      id: string;
      status: string;
      moderation_source: string | null;
      moderation_reason: string | null;
    }>).find((m) => m.id === badMsgId);
    expect(consoleMsg?.status).toBe('shadow_hidden');
    expect(consoleMsg?.moderation_source).toBe('ai');
    expect(consoleMsg?.moderation_reason).toBe('阴阳怪气质疑直播真实性');

    // 2.5 安全防线：哪怕是超管/主账号进入开播台，也绝对不能看到被屏蔽评论（防止共享屏幕曝光）
    const studioSessionBefore = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/studio/${room.room_code}/session`,
      headers: { cookie: superCookie },
    });
    expect(studioSessionBefore.statusCode).toBe(200);
    expect((studioSessionBefore.json().messages as Array<{ id: string }>).some((m) => m.id === badMsgId)).toBe(false);

    // 3. 控场台一键「误判放行」 -> 立即广播给观众 B 且历史记录恢复可见
    const approveRes = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/admin/rooms/${room.id}/messages/${badMsgId}/approve`,
      headers: { cookie: superCookie },
    });
    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.json().message.status).toBe('visible');
    expect(viewerBSse.chunks.join('')).toContain('看着像提前录的');
  });

  it('二期 AI 暖场双开关（总开关 + 观众活跃自动退让开关）、立即试发与录播一键生成脚本', async () => {
    const asrManager = new LiveAsrManager({ apiKey: '' });
    const mockAiService: LiveAiService = {
      enabled: true,
      moderationModel: 'qwen3.8-flash',
      warmupModel: 'qwen3.8-flash',
      scriptModel: 'qwen3.6-plus',
      pickWarmupPersona: () => ({ nickname: '深圳林经理', avatarUrl: 'data:image/svg+xml;utf8,mock', persona: '干货笔记型' }),
      async moderateComment() {
        return { blocked: false, reason: null };
      },
      async generateRealtimeWarmup({ transcriptWindow }) {
        return {
          nickname: '深圳林经理',
          avatarUrl: 'data:image/svg+xml;utf8,avatar-lin',
          content: transcriptWindow.includes('私域转化') ? '私域转化这三步讲得太实用了' : '跟着老师一起记笔记',
        };
      },
      async generateRecordedWarmupScripts({ title }) {
        return {
          scripts: [
            { trigger_second: 15, nickname: '杭州陈总', content: `${title}开场就很有干货` },
            { trigger_second: 75, nickname: '广州周主管', content: '刚才这个案例可以直接套用' },
          ],
          transcriptExcerpt: '[10s] 欢迎来到本期实战分享',
        };
      },
    };

    const { app } = setup({ aiService: mockAiService, asrManager });
    const superCookie = `${COOKIE_NAME}=${SUPER_TOKEN}`;

    const created = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
      payload: {
        room_code: 'ai-warm-902',
        title: 'AI 拟真暖场测试',
        stream_mode: 'rtmp',
        status: 'live',
        scheduled_start_at: '2026-12-30T10:00:00.000Z',
      },
    });
    const room = created.json().room as { id: string; room_code: string };

    // 1. 控场台开启 AI 实时暖场 + 开启「观众活跃自动退让」开关
    const ctrlOn = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/admin/rooms/${room.id}/ai-warmup/control`,
      headers: { cookie: superCookie },
      payload: {
        ai_warmup_enabled: true,
        ai_warmup_frequency: 'high',
        ai_warmup_yield_active: true,
      },
    });
    expect(ctrlOn.statusCode).toBe(200);
    expect(ctrlOn.json().room.ai_warmup_enabled).toBe(true);
    expect(ctrlOn.json().room.ai_warmup_frequency).toBe('high');
    expect(ctrlOn.json().room.ai_warmup_yield_active).toBe(true);

    // 2. 验证「观众活跃时自动退让」开关生效：30 秒内 3 条真评 -> yield=true 时退让，yield=false 时不退让
    const t0 = Date.now();
    asrManager.tryAcquireWarmupSlot(room.id, 'high', true, t0);
    asrManager.recordRealViewerMessage(room.id, t0 + 20_000);
    asrManager.recordRealViewerMessage(room.id, t0 + 21_000);
    asrManager.recordRealViewerMessage(room.id, t0 + 22_000);
    const yieldedCheck = asrManager.tryAcquireWarmupSlot(room.id, 'high', true, t0 + 25_000);
    expect(yieldedCheck.shouldRun).toBe(false);
    expect(yieldedCheck.yielded).toBe(true);

    asrManager.resetSchedule(room.id);
    asrManager.tryAcquireWarmupSlot(room.id, 'high', false, t0);
    const noYieldCheck = asrManager.tryAcquireWarmupSlot(room.id, 'high', false, t0 + 25_000);
    expect(noYieldCheck.shouldRun).toBe(true);
    asrManager.releaseWarmupSlot(room.id, 'high', true, t0 + 25_000);

    // 3. 注入讲师口播并点「立即试发一条」 -> 紧扣讲师口播且带拟真头像
    asrManager.appendTranscript(room.id, '接下来我们重点拆解私域转化的三个关键动作');
    const trigRes = await app.inject({
      method: 'POST',
      url: `/v1/private-content/live/admin/rooms/${room.id}/ai-warmup/trigger-now`,
      headers: { cookie: superCookie },
    });
    expect(trigRes.statusCode).toBe(201);
    expect(trigRes.json().message.content).toBe('私域转化这三步讲得太实用了');
    expect(trigRes.json().message.sender_avatar_url).toBe('data:image/svg+xml;utf8,avatar-lin');

    // 4. 录播模拟一键生成时间轴暖场脚本
    const genRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/ai-warmup/generate-scripts',
      headers: { cookie: superCookie },
      payload: {
        title: '春季增长实战课',
        video_url: 'https://cdn.example-live.com/demo/course.mp4',
        video_duration_seconds: 600,
      },
    });
    expect(genRes.statusCode).toBe(200);
    expect(genRes.json().model).toBe('qwen3.6-plus');
    expect(genRes.json().scripts).toHaveLength(2);
    expect(genRes.json().scripts[0].trigger_second).toBe(15);
  });

  it('AI 语义审核防洪峰：纯正向短词 0ms 直通，高并发相同评论合并为 1 次 AI 调用并复用 10 秒缓存', async () => {
    let fetchCalls = 0;
    const mockFetch: typeof fetch = async () => {
      fetchCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"blocked":true,"reason":"疑似刷屏带节奏"}' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const ai = createLiveAiService({ apiKey: 'sk-test-key', fetchImpl: mockFetch });
    const persona = ai.pickWarmupPersona();
    expect(persona.avatarUrl.length).toBeLessThanOrEqual(512);

    // 1. 纯正向极短互动词 0ms 直通，不消耗 AI 调用
    for (const safeText of ['1', '666', '收到！', '老师好', '想要']) {
      const res = await ai.moderateComment({
        content: safeText,
        roomTitle: '新品发布会',
        level: 'standard',
        customRules: '',
      });
      expect(res.blocked).toBe(false);
    }
    expect(fetchCalls).toBe(0);

    // 2. 10 条完全相同的负面刷屏评论并发到达 -> 合并为 1 次 AI 请求，全部精准拦截
    const burst = await Promise.all(
      Array.from({ length: 10 }, () =>
        ai.moderateComment({
          content: '全是托别信啊大家快跑',
          roomTitle: '新品发布会',
          level: 'standard',
          customRules: '',
        }),
      ),
    );
    expect(fetchCalls).toBe(1);
    expect(burst.every((r) => r.blocked && r.reason === '疑似刷屏带节奏')).toBe(true);

    // 3. 10 秒内再次出现同一评论 -> 命中缓存不重复调 AI
    const cachedRes = await ai.moderateComment({
      content: '全是托别信啊大家快跑',
      roomTitle: '新品发布会',
      level: 'standard',
      customRules: '',
    });
    expect(fetchCalls).toBe(1);
    expect(cachedRes.blocked).toBe(true);
  });

  it('三期微信小程序外部观众：首次强制授权头像昵称 → 一次性换票登录 → 二次无感直通 → 仅可看公开场次并带微信头像发言', async () => {
    const mockWechatClient: WechatClient = {
      async exchangeCode(code) {
        if (code === 'wx-code-alice') return { openid: 'oLiveAlice123456', unionid: 'uAlice' };
        throw new Error('WECHAT_LOGIN_FAILED');
      },
      async generateMiniProgramScheme(path, query) {
        return `weixin://dl/business/?t=mock_${encodeURIComponent(`${path}?${query}`)}`;
      },
    };
    const { app } = setup({
      wechatClient: mockWechatClient,
      wechatAppId: 'wxad7c7575aa558cbf',
    });
    const superCookie = `${COOKIE_NAME}=${SUPER_TOKEN}`;

    // 1. 创建两场直播：一场仅系统账号可见（默认 all），一场公开给微信小程序外部观众（public）
    const internalRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
      payload: {
        room_code: 'internal-01',
        title: '内部专属培训',
        scheduled_start_at: '2026-12-28T09:00:00.000Z',
        status: 'live',
        visibility_mode: 'all',
      },
    });
    expect(internalRes.statusCode).toBe(201);

    const publicRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
      payload: {
        room_code: 'public-01',
        title: '星火直播新品公开课',
        scheduled_start_at: '2026-12-28T09:00:00.000Z',
        status: 'live',
        visibility_mode: 'public',
      },
    });
    expect(publicRes.statusCode).toBe(201);
    const publicRoomId = publicRes.json().room.id as string;

    // 2. 管理端获取微信 H5 分享链接与状态
    const shareRes = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/admin/rooms/${publicRoomId}/wechat-share`,
      headers: { cookie: superCookie },
    });
    expect(shareRes.statusCode).toBe(200);
    expect(shareRes.json().is_public).toBe(true);
    expect(shareRes.json().share_mode).toBe('wechat_oa_h5');
    expect(shareRes.json().web_url).toBe('https://live.example-live.com/room/public-01');

    // 3. 微信用户首次进入：未完善头像昵称 -> 返回 profile_completed=false 与 profile_token
    const firstLogin = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/wechat/login',
      payload: { code: 'wx-code-alice', room_code: 'public-01' },
    });
    expect(firstLogin.statusCode).toBe(200);
    expect(firstLogin.json().profile_completed).toBe(false);
    expect(firstLogin.json().room.accessible).toBe(true);
    const profileToken = firstLogin.json().profile_token as string;
    expect(profileToken).toBeTruthy();

    // 4. 提交微信昵称与头像 -> 签发一次性 ticket
    const saveProfile = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/wechat/profile',
      payload: {
        profile_token: profileToken,
        nickname: '林小晴',
        avatar_url: '/v1/private-content/live/media/wx-avatar-alice',
      },
    });
    expect(saveProfile.statusCode).toBe(200);
    const ticket = saveProfile.json().ticket as string;
    expect(ticket).toBeTruthy();

    // 5. <web-view> 网页用一次性 ticket 换取同域 Cookie 会话
    const exchangeRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/wechat/exchange',
      payload: { ticket },
    });
    expect(exchangeRes.statusCode).toBe(200);
    expect(exchangeRes.json().viewer.account_type).toBe('wechat');
    expect(exchangeRes.json().viewer.display_name).toBe('林小晴');
    expect(exchangeRes.json().viewer.avatar_url).toBe('/v1/private-content/live/media/wx-avatar-alice');
    const wxCookie = extractCookie(exchangeRes.headers['set-cookie'], 'live_live_viewer');
    expect(wxCookie).toBeTruthy();

    // 5b. 同一 ticket 禁止重放
    const replayRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/wechat/exchange',
      payload: { ticket },
    });
    expect(replayRes.statusCode).toBe(401);

    // 6. 微信观众看大厅只看到公开场次，访问内部场次被 403 拦截
    const wxLobby = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/lobby',
      headers: { cookie: wxCookie },
    });
    expect(wxLobby.statusCode).toBe(200);
    expect(wxLobby.json().live.map((r: { room_code: string }) => r.room_code)).toEqual(['public-01']);

    const denyInternal = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/rooms/internal-01',
      headers: { cookie: wxCookie },
    });
    expect(denyInternal.statusCode).toBe(403);

    // 7. 微信观众进入公开场次发评论，自动携带微信授权头像
    const sendMsg = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/rooms/public-01/messages',
      headers: { cookie: wxCookie },
      payload: { content: '微信里打开很流畅！' },
    });
    expect(sendMsg.statusCode).toBe(201);
    expect(sendMsg.json().message.sender_name).toBe('林小晴');
    expect(sendMsg.json().message.sender_avatar_url).toBe('/v1/private-content/live/media/wx-avatar-alice');

    // 8. 同一微信用户第二次进入：直接 profile_completed=true 免二次授权
    const secondLogin = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/wechat/login',
      payload: { code: 'wx-code-alice', room_code: 'public-01' },
    });
    expect(secondLogin.statusCode).toBe(200);
    expect(secondLogin.json().profile_completed).toBe(true);
    expect(secondLogin.json().ticket).toBeTruthy();
  });

  it('方案A 服务号 H5 网页授权：一键跳转授权 → 回调落库微信昵称并签发一次性 ticket → 换票登录发评论 + JS-SDK 签名', async () => {
    const mockOaClient = {
      appId: 'wxoa1234567890abcd',
      authorizeUrl(state: string, redirectUri: string) {
        return `https://open.weixin.qq.com/connect/oauth2/authorize?appid=wxoa1234567890abcd&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=snsapi_userinfo&state=${encodeURIComponent(state)}#wechat_redirect`;
      },
      async exchangeCode(code: string) {
        return { accessToken: `oa_tok_${code}`, openid: `oa_openid_${code}` };
      },
      async refreshAuthorization(refreshToken: string) {
        return { accessToken: 'oa_tok_refreshed', openid: 'oa_openid_refreshed', refreshToken };
      },
      async fetchProfile() {
        return { nickname: '陈经理（微信）', avatarUrl: null };
      },
      async fetchUserInfo() {
        return { subscribed: true, nickname: '陈经理（微信）', avatarUrl: null };
      },
      async downloadAvatar() {
        throw new Error('no avatar in mock');
      },
      async signJsSdk(url: string) {
        return {
          appId: 'wxoa1234567890abcd',
          timestamp: 1798686000,
          nonceStr: 'mocknonce123',
          signature: `sig_for_${url.length}`,
        };
      },
    };

    const { app } = setup({
      officialAccountClient: mockOaClient,
      publicOrigin: 'https://api.example-live.com',
    });
    const superCookie = `${COOKIE_NAME}=${SUPER_TOKEN}`;

    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/admin/rooms',
      headers: { cookie: superCookie },
      payload: {
        room_code: 'oa-public-01',
        title: '服务号公开直播间',
        scheduled_start_at: '2026-12-31T09:00:00.000Z',
        status: 'live',
        visibility_mode: 'public',
      },
    });
    expect(createRes.statusCode).toBe(201);

    // 1. 公开预览接口返回 wechat_oa_enabled=true
    const pubRes = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/rooms/oa-public-01/public',
    });
    expect(pubRes.statusCode).toBe(200);
    expect(pubRes.json().room.is_public).toBe(true);
    expect(pubRes.json().room.wechat_oa_enabled).toBe(true);

    // 2. 发起服务号 OAuth 授权 -> 302 到 open.weixin.qq.com，回调地址落在 api.example-live.com
    const startRes = await app.inject({
      method: 'GET',
      url: '/v1/private-content/live/auth/wechat-oa/start?room=oa-public-01',
    });
    expect(startRes.statusCode).toBe(302);
    const authLocation = String(startRes.headers.location ?? '');
    expect(authLocation).toContain('https://open.weixin.qq.com/connect/oauth2/authorize');
    expect(authLocation).toContain(encodeURIComponent('https://api.example-live.com/v1/private-content/live/auth/wechat-oa/callback'));
    const state = new URL(authLocation).searchParams.get('state') ?? '';
    expect(state).toBeTruthy();

    // 3. 微信回调携带 code + state -> 302 回 live.example-live.com 并附带一次性 wx_ticket
    const cbRes = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/auth/wechat-oa/callback?code=oa-code-01&state=${encodeURIComponent(state)}`,
    });
    expect(cbRes.statusCode).toBe(302);
    const cbLocation = String(cbRes.headers.location ?? '');
    expect(cbLocation).toContain('https://live.example-live.com/room/oa-public-01?wx_ticket=');
    const wxTicket = new URL(cbLocation).searchParams.get('wx_ticket') ?? '';
    expect(wxTicket).toBeTruthy();

    // 4. 用 wx_ticket 换取同域 Cookie 并成功发言
    const exRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/auth/wechat/exchange',
      payload: { ticket: wxTicket },
    });
    expect(exRes.statusCode).toBe(200);
    expect(exRes.json().viewer.display_name).toBe('陈经理（微信）');
    const cookie = extractCookie(exRes.headers['set-cookie'], 'live_live_viewer');
    expect(cookie).toBeTruthy();

    const msgRes = await app.inject({
      method: 'POST',
      url: '/v1/private-content/live/rooms/oa-public-01/messages',
      headers: { cookie },
      payload: { content: '服务号一键进来真方便！' },
    });
    expect(msgRes.statusCode).toBe(201);
    expect(msgRes.json().message.sender_name).toBe('陈经理（微信）');

    // 5. JS-SDK 签名接口：合法 live.example-live.com URL 返回签名，非白名单域名返回 enabled=false
    const jsOk = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/auth/wechat-oa/jsconfig?url=${encodeURIComponent('https://live.example-live.com/room/oa-public-01')}`,
    });
    expect(jsOk.statusCode).toBe(200);
    expect(jsOk.json().enabled).toBe(true);
    expect(jsOk.json().appId).toBe('wxoa1234567890abcd');

    const jsDeny = await app.inject({
      method: 'GET',
      url: `/v1/private-content/live/auth/wechat-oa/jsconfig?url=${encodeURIComponent('https://evil.example.com/room/oa-public-01')}`,
    });
    expect(jsDeny.statusCode).toBe(200);
    expect(jsDeny.json().enabled).toBe(false);
  });
});
