# Enterprise Live Room（企业级独立直播间系统）

一套面向 B2B 企业培训、客户答疑与私域获客场景构建的**独立直播间前后端完整方案**，支持浏览器一键共享屏幕实时直播、录播准点模拟直播、AI 实时听讲拟真暖场、双层敏感评论风控、微信服务号 H5 生态打通以及会后数据复盘与多工作表 Excel 导出。

> 本仓库为独立提取并脱敏后的个人项目归档（Vue 3 + TypeScript 前端 + Fastify + Node.js 22 直播核心后端模块与完整单测）。

---

## 核心功能亮点

### 1. 双模式直播开播与播放
- **浏览器一键共享屏幕实时直播（RTMP / WebRTC 桥接）**：支持共享桌面 / 应用窗口 / 浏览器标签页、采集系统音频、麦克风 **85Hz 高通滤波（切交流哼声）+ 防削波限幅**、叠加讲师摄像头画中画、云端自动录制并一键开放回放。
- **录播模拟直播**：上传视频按开播时间由服务端时钟精确同步播放进度，支持 AI 一键生成时间轴暖场脚本。
- **主播独立悬浮看评窗**：共享电脑屏幕时，主播可通过独立悬浮窗口无遮挡实时查看互动评论，且**被屏蔽评论对主播端也彻底隐藏**，防止屏幕共享曝光。
- **全端播放体验**：基于 `hls.js` / `mpegts.js` 适配 PC、移动端及微信内浏览器，支持全屏、弹幕、浮空点赞动画、深浅色主题切换。

### 2. 控场台、AI 拟真暖场与双层评论风控
- **AI 听讲实时自动暖场**：实时语音识别（ASR）监听主讲人讲课内容，按预设低/中/高频结合上下文生成自然观众评论；支持**活跃自动退让**（真评活跃时自动跳过）与一键「试发一条」。
- **氛围基数区间随机化**：创建场次时可配置在线人数与点赞的区间范围（如 `40–60`），自动随机生成初始基数；观众端与主播端数据严密隔离，不暴露任何内部控场数据。
- **敏感评论双层拦截**：内置 + 自定义敏感词库毫秒级前置拦截（涵盖不友好、阴阳怪气、质疑类词条），叠加 LLM AI 模型语义兜底审核；被拦截评论采用「仅发言人自见（Shadow Hidden）」策略，避免引发二次冲突。

### 3. 多租户权限与微信服务号 H5 闭环
- **三级观看权限**：全系统账号可见 / 仅指定客户企业可见（支持全称、简称/别名、企业 ID 实时下拉搜索多选）/ 公开（微信扫码或链接外部可看）。
- **微信服务号 H5 生态**：公开场次支持微信内 OAuth 一键授权头像昵称免密入场，集成微信 JS-SDK 自定义转发卡片，并提供腾讯会议风格动态邀请文案、二维码与 Canvas 分享海报导出。

### 4. 会后数据复盘与多工作表 Excel 导出
- **四维真实数据复盘**：场次概览、客户企业参会汇总（含指定企业场次的**受邀未到会企业追踪**）、单用户观看明细、真实观众互动记录。
- **一键排除本公司内部账号**：勾选后实时重算 UV/PV、到会率、人均时长、4 档时长留存分布与全部导出报表。
- **零依赖 `.xlsx` 多工作表导出**：内置纯 TypeScript OOXML 生成器，一键导出含 4 个工作表的标准 Excel 文件（Excel / WPS 直接打开无格式告警），同时支持单表 CSV 导出。

---

## 系统架构

```mermaid
flowchart LR
    subgraph Client["前端应用 (web/ · Vue 3 + Vite + TS)"]
        Lobby["观众大厅 / 系列专栏"]
        Room["直播观看页 (HLS / FLV / 弹幕)"]
        Studio["浏览器共享屏幕演播室 + 悬浮看评窗"]
        Admin["管理后台 (场次 / 实时控场 / 风控 / 会后复盘)"]
    end

    subgraph Server["直播核心后端 (server/modules/live/ · Fastify + Node 22)"]
        Routes["REST API & SSE 实时推送"]
        Hub["房间实时状态 Hub"]
        Bridge["WebM → RTMP 推流桥接"]
        ASR["实时 ASR 听讲 & AI 暖场调度"]
        Filter["敏感词 + AI 语义双层风控"]
        Repo["MySQL / Memory 双实现仓储"]
    end

    Client <--> Routes
    Routes <--> Hub
    Studio --> Bridge
    Bridge --> ASR
    Routes --> Filter
    Routes --> Repo
```

---

## 目录结构

```text
enterprise-live-room/
├── web/                          # 独立直播间前端 (Vue 3 + TypeScript + Vite)
│   ├── src/
│   │   ├── views/                # 大厅、专栏、观众页、演播室、后台管理(控场/复盘/风控等)
│   │   ├── components/           # 视频播放器、弹幕、悬浮看评窗、微信分享与海报弹窗等
│   │   ├── composables/          # 主题、微信 JS-SDK 分享、状态缓存等组合式函数
│   │   ├── utils/xlsxExport.ts   # 零依赖 OOXML (.xlsx) 多工作表与 CSV 导出工具
│   │   └── api/                  # API 请求封装与时间/时长格式化
│   └── package.json
└── server/                       # 直播间后端核心模块 (Node 22 + Fastify + TypeScript)
    ├── modules/live/
    │   ├── live-routes.ts        # 全部直播 REST / SSE / 微信 OAuth / 复盘统计路由
    │   ├── live-repository.ts    # MySQL 仓储实现
    │   ├── live-memory-repository.ts # 内存仓储实现（便于单测与无库调试）
    │   ├── live-hub.ts           # 实时在线人数、心跳与消息广播中心
    │   ├── live-rtmp-bridge.ts   # 浏览器媒体流到 RTMP 推流桥接
    │   ├── live-asr-manager.ts   # 实时听讲语音识别与 AI 暖场节奏调度
    │   ├── live-ai-service.ts    # AI 暖场、录播脚本生成与评论语义审核服务
    │   ├── live-content-filter.ts# 本地敏感词前置过滤引擎
    │   ├── live-stream-provider.ts # 推拉流鉴权 URL 生成与回调验签
    │   ├── live-auth.ts          # 观众 / 演播室 / 控场多角色鉴权
    │   └── live-types.ts         # 领域模型与权限/播放状态纯函数
    └── test/
        └── live-room.test.ts     # 21 项核心业务链路自动化单元测试 (Vitest)
```

---

## 技术栈

- **前端**：Vue 3 (`<script setup>`), TypeScript, Vite 6, Vue Router 4, `hls.js`, `mpegts.js`, `qrcode`
- **后端**：Node.js 22, Fastify 5, TypeScript, Zod 4, MySQL (`mysql2`), Server-Sent Events (SSE), Vitest 5
- **音视频 & AI**：Web Audio API（高通滤波 + 限幅）, MediaRecorder, FFmpeg RTMP Bridge, 实时 ASR + LLM 暖场/审核

---

## 前端本地运行

```bash
cd web
npm install
npm run dev
```

构建生产包：

```bash
cd web
npm run build
```

> 说明：`server/modules/live/` 为从宿主服务中提取的独立业务模块（依赖宿主 Fastify 实例、MySQL 连接池与鉴权适配器），可直接参考 `server/test/live-room.test.ts` 中的装配方式集成到任意 Fastify 服务中。
