/**
 * 直播间公屏敏感词 / 负面评价过滤与暖场拟真昵称池。
 * 命中敏感词后走「自见屏蔽」：仅发言人自己可见、其他观众不可见、控场台标红告警。
 */

export const BUILTIN_SENSITIVE_WORDS: readonly string[] = [
  // 公司与产品负面攻击 / 舆情风险词
  '骗子',
  '诈骗',
  '割韭菜',
  '黑心',
  '垃圾公司',
  '垃圾产品',
  '虚假宣传',
  '跑路',
  '卷款',
  '传销',
  '资金盘',
  '杀猪盘',
  '坑人',
  '坑蒙拐骗',
  '退钱',
  '退款维权',
  '集体维权',
  '315曝光',
  '投诉举报',
  // 质疑真假 / 刷量 / 录播拆台词（<1ms 本地拦截，减少 AI 兜底开销）
  '都是托',
  '全是托',
  '请的托',
  '托儿',
  '水军',
  '全是水军',
  '假直播',
  '录播骗人',
  '放的录播',
  '是录播吧',
  '假人数',
  '刷人数',
  '刷的人数',
  '人数假的',
  '在线人数假的',
  '挂机器人',
  '都是机器人',
  '全是机器人',
  '假评论',
  '刷的赞',
  '刷赞的',
  '全是剧本',
  '自导自演',
  '演戏呢',
  // 阴阳怪气 / 嘲讽劝退词
  '智商税',
  '收智商税',
  '画大饼',
  '又来画大饼',
  '韭菜',
  '忽悠人',
  '大忽悠',
  '纯忽悠',
  '别忽悠',
  '谁信谁傻',
  '骗小白',
  '割小白',
  '别上当',
  '千万别信',
  '赶紧跑',
  '快跑吧',
  '都是套路',
  '套路深',
  '真能吹',
  '吹牛逼',
  '笑死人了',
  '演给谁看',
  '装什么',
  // 不友好 / 挑衅 / 竞品引流与常见违规词
  '讲得什么玩意',
  '什么破玩意',
  '垃圾直播',
  '听不下去',
  '浪费时间',
  '滚出去',
  '闭嘴',
  '傻逼',
  '妈的',
  '操你',
  '滚蛋',
  '去死',
  '废物',
  '代开发票',
  '刷单兼职',
  '加我微信私聊',
  '低价破解版',
  '我有更便宜的',
  '私信我便宜',
];

export const WARMUP_NICKNAME_POOL: readonly string[] = [
  '华东-陈总',
  '深圳林经理',
  '广州周主管',
  '杭州王老师',
  '成都李总',
  '北京赵总监',
  '武汉刘经理',
  '苏州吴主管',
  '南京何总',
  '长沙黄经理',
  '郑州杨总',
  '重庆孙总监',
  '西安马经理',
  '青岛徐总',
  '宁波朱经理',
  '厦门许主管',
  '合肥邓经理',
  '佛山梁总',
  '东莞蔡经理',
  '运营小张',
  '销售小陈',
  '项目经理-老周',
  '门店负责人-林姐',
  '区域合伙人-高总',
  '增长顾问-沈明',
  '客户成功-唐琳',
  '渠道总监-谢总',
  '品牌主理人-苏晴',
  '实战班-韩同学',
  '企业号-彭经理',
];

export function pickRandomWarmupNickname(): string {
  const index = Math.floor(Math.random() * WARMUP_NICKNAME_POOL.length);
  return WARMUP_NICKNAME_POOL[index] ?? '企业学员';
}

/**
 * 规范化文本用于敏感词匹配：
 * - 统一转小写；
 * - 去掉空格、零宽字符和常见插入干扰符号（如「骗 子」「骗.子」「割-韭-菜」）。
 */
export function normalizeForFilter(input: string): string {
  return input
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u200B-\u200D\uFEFF._\-*/\\|~`!@#$%^&()+=[\]{};:'",<>?，。！？、；：“”‘’（）【】《》—…·]+/g, '');
}

export function matchSensitiveWords(
  content: string,
  customWords: readonly string[],
  includeBuiltin: boolean,
): string[] {
  const normalizedContent = normalizeForFilter(content);
  if (!normalizedContent) return [];

  const dictionary = new Map<string, string>();
  const register = (word: string) => {
    const trimmed = word.trim();
    if (!trimmed) return;
    const normalizedWord = normalizeForFilter(trimmed);
    if (!normalizedWord) return;
    if (!dictionary.has(normalizedWord)) {
      dictionary.set(normalizedWord, trimmed);
    }
  };

  if (includeBuiltin) {
    for (const word of BUILTIN_SENSITIVE_WORDS) register(word);
  }
  for (const word of customWords) register(word);

  const matched: string[] = [];
  for (const [normalizedWord, originalWord] of dictionary.entries()) {
    if (normalizedContent.includes(normalizedWord)) {
      matched.push(originalWord);
    }
  }
  return matched;
}
