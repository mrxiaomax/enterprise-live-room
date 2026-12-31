import type { LiveAiModerationLevel } from './live-types.js';

export interface LiveAiModerationResult {
  blocked: boolean;
  reason: string | null;
  timedOut?: boolean;
}

export interface LiveAiWarmupDraft {
  nickname: string;
  avatarUrl: string | null;
  content: string;
}

export interface LiveAiScriptItem {
  trigger_second: number;
  nickname: string;
  content: string;
}

export interface LiveAiServiceOptions {
  apiKey?: string;
  baseUrl?: string;
  moderationModel?: string;
  warmupModel?: string;
  scriptModel?: string;
  moderationTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface LiveAiService {
  readonly enabled: boolean;
  readonly moderationModel: string;
  readonly warmupModel: string;
  readonly scriptModel: string;
  moderateComment(input: {
    content: string;
    roomTitle: string;
    level: LiveAiModerationLevel;
    customRules: string;
  }): Promise<LiveAiModerationResult>;
  generateRealtimeWarmup(input: {
    roomTitle: string;
    roomDescription: string;
    speakerName: string;
    transcriptWindow: string;
    recentMessages: string[];
  }): Promise<LiveAiWarmupDraft | null>;
  generateRecordedWarmupScripts(input: {
    roomTitle: string;
    roomDescription: string;
    speakerName: string;
    videoPublicUrl: string;
    durationSeconds: number;
    targetCount?: number;
    transcriptOverride?: Array<{ startSecond: number; text: string }>;
  }): Promise<{
    scripts: LiveAiScriptItem[];
    transcriptExcerpt: string;
  }>;
  pickWarmupPersona(recentNames?: readonly string[]): {
    nickname: string;
    avatarUrl: string;
    persona: string;
  };
}

const DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const DEFAULT_MODERATION_MODEL = process.env.LIVE_AI_MODERATION_MODEL?.trim() || 'qwen3.8-flash';
const DEFAULT_WARMUP_MODEL = process.env.LIVE_AI_WARMUP_MODEL?.trim() || 'qwen3.8-flash';
const DEFAULT_SCRIPT_MODEL = process.env.LIVE_AI_SCRIPT_MODEL?.trim() || 'qwen3.8-flash';

/** 直播间高频纯正向极短互动词（仅做精确匹配，0ms 直通免调 AI，避免千人“扣1”触发限流） */
const SAFE_SHORT_INTERACTIONS = new Set([
  '1', '11', '111', '2', '3', '6', '66', '666', '888', '999',
  '好', '好的', '好滴', '收到', '支持', '赞', '点赞', '谢谢', '感谢', '感谢老师',
  '老师好', '讲得好', '讲得很好', '想要', '要', '报名', '已报名', '收藏', '已收藏',
  '学到了', '清晰', '很清晰', '听到了', '正常', '来了', '打卡', '冲', '牛', '厉害',
  '太好了', '明白', '明白了', '懂了', '了解', '有收获', '期待', '加油', '棒', '很棒',
]);

function isSafeShortInteraction(raw: string): boolean {
  const cleaned = raw
    .normalize('NFKC')
    .trim()
    .replace(/[\s!！。,.，~～?？]+$/g, '');
  if (!cleaned || cleaned.length > 8) return false;
  if (/^[0-9]{1,6}$/.test(cleaned)) return true;
  return SAFE_SHORT_INTERACTIONS.has(cleaned);
}

const AI_WARMUP_NICKNAMES: readonly string[] = [
  '华东-陈总', '深圳林经理', '广州周主管', '杭州王老师', '成都李总',
  '北京赵总监', '武汉刘经理', '苏州吴主管', '南京何总', '长沙黄经理',
  '郑州杨总', '重庆孙总监', '西安马经理', '青岛徐总', '宁波朱经理',
  '厦门许主管', '合肥邓经理', '佛山梁总', '东莞蔡经理', '运营小张',
  '销售小陈', '项目经理-老周', '门店负责人-林姐', '区域合伙人-高总', '增长顾问-沈明',
  '客户成功-唐琳', '渠道总监-谢总', '品牌主理人-苏晴', '实战班-韩同学', '企业号-彭经理',
  '无锡陆总', '济南魏经理', '福州蒋主管', '昆明罗总', '天津范总监',
  '常州顾经理', '温州叶总', '珠海廖主管', '南通施总', '嘉兴严经理',
  '私域运营-小宇', '电商负责人-阿杰', '招商经理-芳姐', '企服顾问-老钱', '教培校长-周老师',
];

const PERSONA_STYLES: readonly string[] = [
  '积极共鸣型：对讲师刚讲到的观点或案例表达自然认同，口吻像企业老板或业务负责人',
  '实操提问型：顺着讲师刚讲的细节提出一个简短、接地气的实操小问题',
  '老客背书型：自然提到自己团队落地后的正向体验，切忌浮夸广告感',
  '干货笔记型：提炼讲师刚说的一个关键词，表示记下来了/很受启发',
];

const AVATAR_PALETTES: ReadonlyArray<readonly [string, string, string]> = [
  ['#4e7396', '#2f4c69', '#e8f2fb'],
  ['#5f826c', '#3c5d48', '#eaf6ee'],
  ['#8c6b7e', '#634657', '#f7edf3'],
  ['#9e7758', '#755338', '#fbf1e8'],
  ['#4d7e88', '#305b64', '#e7f5f8'],
  ['#7b7099', '#564b73', '#f2effa'],
  ['#9c6868', '#734545', '#faeded'],
  ['#6e7e58', '#4c5b39', '#f1f5ea'],
  ['#53788f', '#36566b', '#ebf3f8'],
  ['#8f7754', '#695434', '#faf3e7'],
  ['#5c7c73', '#3b5951', '#eaf5f2'],
  ['#866d8c', '#5e4763', '#f5eef7'],
];

/** 生成超紧凑确定性 SVG Data URL 头像（< 280 字符，远小于 VARCHAR(512)，永不外链失效） */
function buildAvatarDataUrl(name: string, idx: number): string {
  const pair = AVATAR_PALETTES[idx % AVATAR_PALETTES.length] ?? AVATAR_PALETTES[0]!;
  const char = Array.from(name.trim())[0]?.toUpperCase() || '客';
  const safeChar = char.replace(/[<>&"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="32" fill="${pair[0]}"/><text x="32" y="34" text-anchor="middle" dominant-baseline="central" fill="${pair[2]}" font-family="sans-serif" font-size="26" font-weight="600">${safeChar}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function extractJsonArray(raw: string): unknown[] | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const start = candidate.indexOf('[');
  const end = candidate.lastIndexOf(']');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function createLiveAiService(options: LiveAiServiceOptions = {}): LiveAiService {
  const apiKey = (options.apiKey ?? process.env.DASHSCOPE_API_KEY ?? '').trim();
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const moderationModel = options.moderationModel?.trim() || DEFAULT_MODERATION_MODEL;
  const warmupModel = options.warmupModel?.trim() || DEFAULT_WARMUP_MODEL;
  const scriptModel = options.scriptModel?.trim() || DEFAULT_SCRIPT_MODEL;
  const moderationTimeoutMs = options.moderationTimeoutMs ?? 1800;
  const fetchImpl = options.fetchImpl ?? fetch;

  // 10 秒审核结果缓存 + 并发同文本去重（防瞬间刷屏触发 429 限流）
  const MOD_CACHE_TTL_MS = 10_000;
  const modCache = new Map<string, { result: LiveAiModerationResult; expiresAt: number }>();
  const modInFlight = new Map<string, Promise<LiveAiModerationResult>>();

  async function chatCompletion(params: {
    model: string;
    systemPrompt: string;
    userPrompt: string;
    maxTokens: number;
    temperature: number;
    timeoutMs: number;
  }): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs);
    try {
      const res = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: params.model,
          temperature: params.temperature,
          max_tokens: params.maxTokens,
          enable_thinking: false,
          messages: [
            { role: 'system', content: params.systemPrompt },
            { role: 'user', content: params.userPrompt },
          ],
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`DashScope HTTP ${res.status}: ${text.slice(0, 160)}`);
      }
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return String(data.choices?.[0]?.message?.content ?? '').trim();
    } finally {
      clearTimeout(timer);
    }
  }

  function pickWarmupPersona(recentNames: readonly string[] = []) {
    const recentSet = new Set(recentNames);
    const pool = AI_WARMUP_NICKNAMES.filter((n) => !recentSet.has(n));
    const source = pool.length ? pool : AI_WARMUP_NICKNAMES;
    const nickname = source[Math.floor(Math.random() * source.length)] ?? '企业学员';
    const hash = Array.from(nickname).reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 0);
    const persona = PERSONA_STYLES[Math.floor(Math.random() * PERSONA_STYLES.length)] ?? PERSONA_STYLES[0]!;
    return {
      nickname,
      avatarUrl: buildAvatarDataUrl(nickname, hash),
      persona,
    };
  }

  async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchImpl(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function transcribeAudioUrl(fileUrl: string): Promise<Array<{ startSecond: number; text: string }>> {
    const submitRes = await fetchWithTimeout(
      'https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'X-DashScope-Async': 'enable',
        },
        body: JSON.stringify({
          model: 'paraformer-v2',
          input: { file_urls: [fileUrl] },
          parameters: { language_hints: ['zh', 'en'] },
        }),
      },
      15_000,
    );
    if (!submitRes.ok) {
      const errText = await submitRes.text().catch(() => '');
      throw new Error(`提交语音转写失败 (${submitRes.status}): ${errText.slice(0, 160)}`);
    }
    const submitJson = (await submitRes.json()) as {
      output?: { task_id?: string };
      message?: string;
    };
    const taskId = submitJson.output?.task_id;
    if (!taskId) {
      throw new Error(submitJson.message || '阿里云未返回语音转写任务 ID');
    }

    // 轮询异步转写任务（前 6 次每 1 秒快查短视频秒出，后续每 2 秒轮询，总计最多 ~100 秒）
    let transcriptionUrl = '';
    for (let attempt = 0; attempt < 50; attempt += 1) {
      await new Promise((r) => setTimeout(r, attempt < 6 ? 1000 : 2000));
      let pollRes: Response;
      try {
        pollRes = await fetchWithTimeout(
          `https://dashscope.aliyuncs.com/api/v1/tasks/${encodeURIComponent(taskId)}`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${apiKey}` },
          },
          10_000,
        );
      } catch {
        continue;
      }
      if (!pollRes.ok) continue;
      const pollJson = (await pollRes.json().catch(() => ({}))) as {
        output?: {
          task_status?: string;
          message?: string;
          results?: Array<{
            transcription_url?: string;
            subtask_status?: string;
            message?: string;
            output?: { transcription_url?: string };
          }>;
        };
      };
      const status = pollJson.output?.task_status;
      if (status === 'SUCCEEDED') {
        const first = pollJson.output?.results?.[0];
        const url = first?.transcription_url || first?.output?.transcription_url || '';
        if (url) {
          transcriptionUrl = url;
          break;
        }
        throw new Error(first?.message || '视频语音转写未返回字幕文件');
      }
      if (status === 'FAILED' || status === 'CANCELED') {
        throw new Error(pollJson.output?.message || '视频语音转写任务失败，请确认视频包含清晰语音且链接可公网访问');
      }
    }

    if (!transcriptionUrl) {
      throw new Error('视频语音转写超时，请稍后重试或缩短视频时长');
    }

    const transRes = await fetchWithTimeout(transcriptionUrl, { method: 'GET' }, 15_000);
    if (!transRes.ok) {
      throw new Error('获取转写字幕结果失败');
    }
    const transJson = (await transRes.json()) as {
      transcripts?: Array<{
        sentences?: Array<{ begin_time?: number; text?: string }>;
      }>;
    };
    const segments: Array<{ startSecond: number; text: string }> = [];
    for (const t of transJson.transcripts ?? []) {
      for (const s of t.sentences ?? []) {
        const txt = (s.text ?? '').trim();
        if (!txt) continue;
        segments.push({
          startSecond: Math.max(0, Math.floor(Number(s.begin_time ?? 0) / 1000)),
          text: txt,
        });
      }
    }
    return segments;
  }

  return {
    enabled: Boolean(apiKey),
    moderationModel,
    warmupModel,
    scriptModel,
    pickWarmupPersona,

    async moderateComment(input) {
      if (!apiKey) {
        return { blocked: false, reason: null };
      }
      // 1. 高频纯正向极短互动词 0ms 直通（仅精确匹配，绝不误放长句）
      if (isSafeShortInteraction(input.content)) {
        return { blocked: false, reason: null };
      }

      // 2. 10 秒结果缓存 + 同文本并发去重
      const nowMs = Date.now();
      const cacheKey = `${input.level}|${input.customRules.trim()}|${input.content.trim().toLowerCase()}`;
      const cached = modCache.get(cacheKey);
      if (cached && cached.expiresAt > nowMs) {
        return cached.result;
      }
      const pending = modInFlight.get(cacheKey);
      if (pending) {
        return pending;
      }

      const levelGuide: Record<LiveAiModerationLevel, string> = {
        loose: '宽松档：仅拦截明显辱骂攻击、诈骗指控、竞品广告引流、违法违规和恶意刷屏带节奏；普通疑问或中性讨论一律放行。',
        standard: '标准档：拦截对本场直播/公司/讲师不友好的负面评价、阴阳怪气、嘲讽挖苦、质疑真假/录播/水军/托、维权煽动、竞品引流和人身攻击；正常的业务提问、中性咨询和正向互动应放行。',
        strict: '严格档：除标准档全部拦截项外，任何消极抱怨、质疑效果、催促不耐烦、偏题负能量或可能影响成交氛围的发言均予以拦截。',
      };

      const systemPrompt = [
        '你是企业私域直播间的实时公屏内容风控审核员。',
        '请判断观众评论是否应该被「自见屏蔽」（即不向其他观众展示）。',
        levelGuide[input.level],
        input.customRules.trim() ? `运营额外补充规则：${input.customRules.trim()}` : '',
        '严格只输出一行 JSON，不要任何解释：{"blocked":true/false,"reason":"不超过18字的中文简短判定理由，放行时为空字符串"}',
      ].filter(Boolean).join('\n');

      const userPrompt = `直播主题：${input.roomTitle}\n观众评论：${input.content}`;

      const task = (async (): Promise<LiveAiModerationResult> => {
        try {
          const raw = await chatCompletion({
            model: moderationModel,
            systemPrompt,
            userPrompt,
            maxTokens: 64,
            temperature: 0.1,
            timeoutMs: moderationTimeoutMs,
          });
          const parsed = extractJsonObject(raw);
          if (!parsed) return { blocked: false, reason: null };
          const blocked = parsed.blocked === true;
          const reason = typeof parsed.reason === 'string' && parsed.reason.trim()
            ? parsed.reason.trim().slice(0, 120)
            : (blocked ? 'AI 判定为不友好或负面带节奏评论' : null);
          const result: LiveAiModerationResult = { blocked, reason };
          if (modCache.size >= 500) {
            const firstKey = modCache.keys().next().value;
            if (firstKey !== undefined) modCache.delete(firstKey);
          }
          modCache.set(cacheKey, { result, expiresAt: Date.now() + MOD_CACHE_TTL_MS });
          return result;
        } catch (err) {
          const isAbort = (err as { name?: string })?.name === 'AbortError';
          return { blocked: false, reason: null, timedOut: isAbort };
        } finally {
          modInFlight.delete(cacheKey);
        }
      })();

      modInFlight.set(cacheKey, task);
      return task;
    },

    async generateRealtimeWarmup(input) {
      if (!apiKey) return null;
      const persona = pickWarmupPersona();
      const systemPrompt = [
        '你在企业私域直播间模拟一位真实在看直播的客户/学员发一条自然公屏评论。',
        `本次扮演角色：${persona.nickname}（${persona.persona}）。`,
        '硬性要求：',
        '1. 紧扣讲师刚刚讲到的具体话题、关键词或场景，让公屏看起来真实在听课；',
        '2. 口语化短句，长度严格控制在 6 到 22 个汉字之间；',
        '3. 禁止 AI 腔（不要出现“太棒了！”、“干货满满，受益匪浅！”这种模板套话），不要超过 1 个感叹号，不要加引号；',
        '4. 不要和最近公屏消息重复。',
        '只输出一条评论正文，不要昵称前缀，不要任何解释。',
      ].join('\n');

      const userPrompt = [
        `直播主题：${input.roomTitle}`,
        input.speakerName ? `主讲人：${input.speakerName}` : '',
        input.roomDescription ? `直播简介：${input.roomDescription.slice(0, 200)}` : '',
        input.transcriptWindow.trim()
          ? `讲师刚刚讲到的内容：\n${input.transcriptWindow.trim().slice(-500)}`
          : '（讲师刚开始热场或正在切换画面，请结合直播主题发一条自然开场互动）',
        input.recentMessages.length
          ? `最近公屏消息（避免重复）：\n- ${input.recentMessages.slice(-8).join('\n- ')}`
          : '',
      ].filter(Boolean).join('\n');

      try {
        const raw = await chatCompletion({
          model: warmupModel,
          systemPrompt,
          userPrompt,
          maxTokens: 60,
          temperature: 0.85,
          timeoutMs: 6000,
        });
        const cleaned = raw
          .replace(/^["'“”「」]+|["'“”「」]+$/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60);
        if (!cleaned) return null;
        return {
          nickname: persona.nickname,
          avatarUrl: persona.avatarUrl,
          content: cleaned,
        };
      } catch {
        return null;
      }
    },

    async generateRecordedWarmupScripts(input) {
      if (!apiKey) {
        throw new Error('未配置阿里云百炼 DASHSCOPE_API_KEY，无法使用 AI 生成暖场脚本');
      }

      const segments = input.transcriptOverride
        ? input.transcriptOverride
        : await transcribeAudioUrl(input.videoPublicUrl);

      const safeDuration = Math.max(
        10,
        input.durationSeconds || (segments.length ? segments[segments.length - 1]!.startSecond + 10 : 300),
      );
      const minSec = safeDuration <= 30 ? 2 : 10;
      const maxSec = Math.max(minSec + 2, safeDuration - (safeDuration <= 30 ? 1 : 10));
      const defaultCount = safeDuration <= 30 ? 3 : Math.round(safeDuration / 90);
      const targetCount = Math.min(30, Math.max(3, input.targetCount ?? defaultCount));

      // 将字幕均匀压缩为带秒数的摘要输入，防止超长
      const formattedLines: string[] = [];
      let totalChars = 0;
      const step = Math.max(1, Math.floor(segments.length / 80));
      for (let i = 0; i < segments.length; i += step) {
        const seg = segments[i]!;
        const line = `[${seg.startSecond}s] ${seg.text}`;
        if (totalChars + line.length > 6000) break;
        formattedLines.push(line);
        totalChars += line.length;
      }

      const transcriptBlock = formattedLines.join('\n');
      const systemPrompt = [
        '你是企业私域直播间的专业场控编导，请根据录播视频带时间戳的口播内容，生成一组按时间轴自动触发的「真实感学员暖场评论」。',
        '要求：',
        `1. 生成 ${targetCount} 条评论，trigger_second 在 ${minSec} 到 ${maxSec} 秒之间均匀合理分布，并紧扣该时间点附近讲师说的话；`,
        '2. 昵称风格像真实企业客户/负责人（如「杭州林总」「深圳周经理」「运营小陈」），不要重复；',
        '3. 每条评论 6-22 字，口语自然，穿插认同、实操小提问、记笔记、老客反馈，严禁模板化 AI 腔；',
        '4. 严格输出 JSON 数组，不要其他任何文字：[{"trigger_second":15,"nickname":"杭州林总","content":"..."}]',
      ].join('\n');

      const userPrompt = [
        `直播主题：${input.roomTitle}`,
        input.speakerName ? `主讲人：${input.speakerName}` : '',
        input.roomDescription ? `简介：${input.roomDescription.slice(0, 300)}` : '',
        `视频总时长：${safeDuration} 秒`,
        transcriptBlock
          ? `视频语音转写内容（带秒数）：\n${transcriptBlock}`
          : '（未提取到明显人声，请结合直播主题与时长均匀编排自然暖场互动）',
      ].filter(Boolean).join('\n');

      const raw = await chatCompletion({
        model: scriptModel,
        systemPrompt,
        userPrompt,
        maxTokens: 2000,
        temperature: 0.75,
        timeoutMs: 30000,
      });

      const arr = extractJsonArray(raw);
      if (!arr || !arr.length) {
        throw new Error('AI 未能解析出有效的暖场脚本，请重试');
      }

      const scripts: LiveAiScriptItem[] = [];
      for (const item of arr) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const content = String(obj.content ?? '').trim().slice(0, 200);
        if (!content) continue;
        const sec = Math.max(0, Math.min(safeDuration, Math.round(Number(obj.trigger_second) || 0)));
        const nickname = String(obj.nickname ?? '').trim().slice(0, 40) || pickWarmupPersona().nickname;
        scripts.push({ trigger_second: sec, nickname, content });
      }
      scripts.sort((a, b) => a.trigger_second - b.trigger_second);

      return {
        scripts,
        transcriptExcerpt: formattedLines.slice(0, 10).join(' ').slice(0, 300),
      };
    },
  };
}
