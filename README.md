# dsh-plugin-chara-v2

**DeepSeek Harness (DSH)** 的无头、零运行时依赖、惰性热重载 **Character Card V2 / V3 & 世界书（Lorebook）** 注入插件。

- **单文件零依赖**：构建产物 `dist/index.js` `< 50 KB`（minified ESM），`dependencies: {}`，运行期仅 `import` Node 内置模块（`node:crypto` / `node:fs` / `node:os` / `node:path` / `node:zlib`），无任何 `.node` 原生模块或三方包依赖，开箱兼容 Windows / macOS / Linux / Android PRoot ARM64。
- **数据主权与零污染**：对本地角色卡与世界书**绝对只读**，不建私有数据库、不在磁盘写任何缓存文件、绝不向 `ctx.sessions` 写入假消息（与 ReMe 等长期记忆插件天然无冲突、零记忆污染）。
- **惰性 `stat` 热重载**：不启用 `fs.watch` / `chokidar`，每次组装前按需执行轻量 `statSync` 比对 `mtimeMs + size`，文件未改零读取零重编；编辑保存后下一轮对话即刻生效；文件损坏或临时缺失时自动保留 Last-Known-Good 缓存。
- **跨通道全覆盖**：支持 Web / Headless / IM Gateway / `DSH-GO`，通过监听 `agent/inbox/claimed` 确保 `/new` 空白会话的**第一句话**即可触发动态世界书，并内置子代理（Subagent）隔离保护。

---

## 功能特性

- **多格式角色卡解析**
  - 原生支持 Character Card **V2**（`chara_card_v2`）、**V3** 包装格式及 **V1** 平铺 JSON，自动处理 UTF-8 BOM 与 CRLF。
  - **纯 JS PNG 角色卡解析**：基于 `node:zlib` + `Buffer` 直接提取 `tEXt` / `zTXt` / `iTXt`（含压缩块）元数据，优先读取 `ccv3` 并自动回退至 `chara`。
  - 支持大小写不敏感的 `{{char}}` / `{{user}}` / `{{original}}` 宏替换与可选 CJK 空格归一化（`normalizeCjkSpacing`）。
- **完整 Lorebook / World Info 语义**
  - 支持卡内 `character_book` + 多份外部附加世界书（`extraLorebooks`，同时兼容 V2 数组与 SillyTavern 字典格式 World Info JSON，主卡优先去重，按文件独立惰性热重载）。
  - 静态常驻条目（`constant: true`）在读卡时合入静态核心；动态条目支持普通关键词、`case_sensitive`、`/regex/flags` 正则、选择性次级词（`AND_ANY` / `AND_ALL` / `NOT_ANY` / `NOT_ALL`）、多轮递归扫描（`recursiveScanning` / `maxRecursionDepth`）以及零依赖 CJK 友好 Token 预算裁剪。
  - **严格扫描隔离**：仅扫描最近 `N` 条真实 `user` / `assistant` 纯文本对话，自动剔除 `system` 提示词、`runtime-context` / `time-context` / `reme-memory` 等合成用户消息、`tool/call` / `tool/result` 以及 `<think>` / `reasoning` 思考链，避免工具输出误触发世界书。
- **Prompt 分段编排与 Prefix Cache 友好**
  - 静态核心采用固定模板渲染，跨轮次字节级稳定（可通过 `/chara-status` 查看 `core#<hash>` 校验）。
  - 支持 `dynamicChannel: 'section' | 'context'`（动态世界书与环境上下文可选放入 System Prompt 后段或瞬态 Context 通道）。
  - 支持在作用域内按需剥离宿主段落（`stripHarnessIdentity` / `stripSections`），并在检测到残留宿主 `personaPrefix` / `personaSuffix` 时告警提示。
- **粗粒度时间与外部天气上下文（可选）**
  - 开启 `enableEnvContext` 后按日期、星期、粗粒度时段分桶（不输出分钟/秒以防破坏缓存）、季节与上次互动间隔分桶注入现实时间参考。
  - 可选 `weatherFilePath` 惰性读取外部定时脚本写入的天气摘要（JSON `{"weather":"小雨 14°C"}` 或纯文本首行），缺失或损坏时静默省略。
- **可选斜杠指令 & 无头 API**
  - 宿主提供 `commands` 服务时自动注册 `/chara-status` 与 `/chara-greeting [index | random | list]`（`commands` 仅作为可选依赖，无头精简宿主下静默跳过）。
  - 导出 `CharaEngine`、`pickGreeting()`、`formatDiagnostics()`、`extractPngCardJson()`，便于自定义 IM 网关适配器直接复用。

---

## 整体架构

### Prompt 分段层级（默认 `order`）

| 段落名 | 默认 `order` | 通道 | 内容与作用 |
| :--- | :---: | :---: | :--- |
| `chara-v2:core` | `10` | `section` | 静态核心前缀：`system_prompt` → `before_char` 常驻世界书 → `description` → `personality` → `scenario` → `after_char` 常驻世界书 → 可选 `impression` → `mes_example`（跨轮次字节级稳定） |
| `chara-v2:memory-bridge` | `5100` | `section` | 可开关/自定义的长期记忆融合口吻指引（配合 ReMe 等记忆插件自然回忆，不提系统词） |
| `chara-v2:lorebook-dynamic` | `10250` | `section` / `context` | 每轮按对话历史实时匹配的动态世界书条目（按 `priority` 降序入选，按 `insertion_order` 升序稳定输出） |
| `chara-v2:env-context` | `10260` | `section` / `context` | 可选粗粒度日期/时段/季节/互动间隔分桶与外部天气摘要 |
| `chara-v2:guardrails` | `10300` | `section` | 尾端风格护栏：原卡 `post_history_instructions` + 可配置 `styleAnchor` |

> 所有注册段落均显式声明 `interpolate: false`，防止卡片或世界书正文中的花括号被宿主模板二次插值；`section.text` 与 `context.text` 保持严格同步返回，符合 DSH `@deepseek-ai/dsh-system-prompt` 契约。

### 源码结构

```text
dsh-plugin-chara-v2/
├─ cordis.patch.yml          # DSH Bundle 自动挂载入口（供插件管理器/CLI安装）
├─ dist/index.js             # 单文件预构建产物（< 50 KB，仅 node:* import）
├─ scripts/
│  ├─ build.mjs              # esbuild 单文件 ESM 打包脚本
│  └─ check-bundle.mjs       # 产物体积、依赖与 import 白名单自动断言
├─ src/
│  ├─ index.ts               # Cordis 宿主适配层（section/context、inbox claimed、assemble 剥离、可选斜杠指令）
│  ├─ engine.ts              # 宿主无关编排核心 CharaEngine、compileCard、pickGreeting、formatDiagnostics
│  ├─ config.ts              # Schemastery 配置 Schema（内联打包，支持 dsh --dump-config-schema）
│  ├─ macro.ts               # {{char}} / {{user}} / {{original}} 宏替换
│  ├─ card/
│  │  ├─ types.ts            # 归一化角色卡与世界书类型
│  │  ├─ normalize.ts        # V1/V2/V3 卡片与 SillyTavern World Info 规范化及合并去重
│  │  ├─ png.ts              # 纯 JS PNG tEXt/zTXt/iTXt 解析（node:zlib）
│  │  └─ lazy-file.ts        # 无 fs.watch 的惰性 stat 缓存 + Last-Known-Good 兜底
│  ├─ lorebook/
│  │  ├─ match.ts            # 普通关键词、/regex/flags、4 种 selectiveLogic 匹配
│  │  ├─ select.ts           # 递归扫描、确定性排序与不截断预算裁剪
│  │  └─ tokens.ts           # 零依赖 CJK 友好 Token 估算器
│  ├─ prompt/
│  │  ├─ core.ts             # 固定顺序 core 模板渲染
│  │  ├─ tail.ts             # guardrails 与 memory-bridge 拼接
│  │  ├─ env.ts              # 粗粒度时间与对话间隔分桶
│  │  └─ weather.ts          # 外部天气 JSON / 纯文本摘要解析
│  ├─ host/
│  │  ├─ history.ts          # DSH v4 SessionEvent 提取、思考链过滤与 pending claimed 合并
│  │  └─ scope.ts            # global / scoped 路由与子代理隔离
│  └─ util/
│     ├─ path.ts             # ~、${DSH_HOME} 与跨平台相对路径解析
│     ├─ text.ts             # BOM/CRLF 归一化与可选 CJK 空格收紧
│     └─ log.ts              # 轻量日志接口
├─ test/                     # node:test 零框架依赖测试套件与自包含测试夹具
└─ docs/                     # DSH-GO 部署指南与本地配置模板
```

---

## 快速安装

### 方式 1：通过 DSH 插件管理器 / CLI 从 GitHub 安装（推荐）

仓库直接附带预构建单文件 `dist/index.js` 且无安装期构建脚本，支持从 GitHub 一键安装与升级：

```bash
# 为目标 Profile 安装
dsh plugin --profile companion add github:lunaria-atelier/dsh-plugin-chara-v2
```

也可在 DSH Web UI / `DSH-GO` 的插件管理器中直接填入 `github:lunaria-atelier/dsh-plugin-chara-v2` 安装。

安装后插件默认以**待机状态**启动（`cardPath` 留空时不注入、不报错），你可以在 DSH 插件设置界面填入角色卡路径，或在 Profile 的 `cordis.patch.yml` 中覆写 `- id: chara-v2` 配置。

### 方式 2：单文件 `file://` 直接挂载（免包管理器 / 适合 `DSH-GO` Local Mode）

将 `dist/index.js` 下载或拷贝到本地任意目录，在 Profile 的 `cordis.patch.yml` 中使用绝对 `file://` URL 挂载即可（注意：Windows 裸路径与 `~` 不被 Node ESM Loader 接受，需写完整 `file://` URL）。

移动端部署细节请参考 [docs/dsh-go-deployment.md](./docs/dsh-go-deployment.md)。

---

## 配置指南（`cordis.patch.yml`）

DSH 的 `cordis.patch.yml` 顶层是 YAML 数组：修改已有项使用 `- id: <rowId>`（整块替换 `config`），新增单文件插件使用 `- insert:`。

> **提示**：Web 模式下切勿选用带 `complete: true` 的 `minimal` preset，否则 DSH 会忽略所有其他段落。

### 示例 A：独立陪伴 Profile（`scopeMode: 'global'`，推荐）

如果你通过**方式 1**安装了插件，只需用 `- id: chara-v2` 覆写配置；若使用**方式 2**单文件挂载，请改用 `- insert:` 并指定 `name: 'file:///...'`。

```yaml
- id: system-prompt
  config:
    includeHarnessIdentity: false
    includeRuntimeContext: false
    personaPrefix: ''
    personaSuffix: ''

- id: harness-dev-context
  disabled: true

- id: chara-v2
  config:
    cardPath: '~/chara-data/card/character_card.json'   # 支持 .json 或 .png
    extraLorebooks: []                                  # 可选：附加世界书 JSON 路径列表
    userName: '你'
    scopeMode: 'global'
    stripHarnessIdentity: true
    # Web 默认 preset-standard 会注入 Coding Agent 段落，命中作用域时一并剥离
    stripSections:
      - 'deployment:persona-prefix'
      - 'harness:source'
      - 'app:web-surface'
    dynamicChannel: 'section'
    enableDynamicLorebook: true
    enableMemoryBridge: true
    enableEnvContext: true
    timezone: 'Asia/Shanghai'
    # weatherFilePath: '~/chara-data/weather.json'      # 可选：外部天气摘要文件
    styleAnchor: >-
      [写作提醒：以第一人称自然口语回复，避免输出星号或括号动作描写与客服套话。]
```

### 示例 B：与编程任务共用同一 Profile（按目录/会话隔离）

```yaml
- id: chara-v2
  config:
    cardPath: '~/chara-data/card/character_card.json'
    scopeMode: 'scoped'
    stripHarnessIdentity: true
    stripSections:
      - 'deployment:persona-prefix'
      - 'harness:source'
      - 'app:web-surface'
    workspacePrefixes:
      - '~/companion-chat'
    sessionPrefixes:
      - 'im:chat:'
      - 'companion-'
    excludeWorkspaces:
      - '~/companion-chat/code'
    skipSubagents: true
```

### 完整配置项说明

| 配置项 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `cardPath` | `string` | `''` | 角色卡 `.json` / `.png` 路径，支持 `~` 与 `${DSH_HOME}`；留空时待机不注入 |
| `extraLorebooks` | `string[]` | `[]` | 附加外部世界书 JSON 路径列表（兼容 V2 数组与 ST 字典格式），各自惰性热重载 |
| `charNameOverride` | `string?` | `undefined` | 覆写 `{{char}}`，默认使用卡内 `name` |
| `userName` | `string` | `'你'` | 替换 `{{user}}` 的称呼 |
| `normalizeCjkSpacing` | `boolean` | `false` | 宏替换后去除 CJK 字符之间的单个半角空格 |
| `includeImpression` | `boolean` | `true` | 将 `data.extensions.impression` 合入 `chara-v2:core` |
| `statCheckIntervalMs` | `number` | `0` | `stat` 检查最小节流间隔（ms），`0` 表示每次组装都检查 |
| `scopeMode` | `'global' \| 'scoped'` | `'global'` | `global` 全通道放行；`scoped` 按排除优先 → 命中放行规则过滤 |
| `workspacePrefixes` | `string[]` | `[]` | `scoped` 模式允许的工作区目录前缀 |
| `workspaceRegex` | `string?` | `undefined` | `scoped` 模式允许的工作区正则表达式 |
| `sessionPrefixes` | `string[]` | `[]` | `scoped` 模式允许的 Session ID 前缀 |
| `excludeWorkspaces` | `string[]` | `[]` | 显式排除的工作区目录前缀（优先级高于允许规则） |
| `excludeSessions` | `string[]` | `[]` | 显式排除的 Session ID 前缀 |
| `skipSubagents` | `boolean` | `true` | 自动跳过子代理（`origin === 'subagent'` 或 `delegationDepth > 0`），避免后台工具任务受人设干扰 |
| `stripHarnessIdentity` | `boolean` | `false` | 命中作用域时在 `system-prompt/assemble` 阶段剥离 `harness:identity` |
| `stripSections` | `string[]` | `[]` | 命中作用域时额外剥离的宿主/preset 段落名 |
| `coreOrder` | `number` | `10` | `chara-v2:core` 排序值 |
| `memoryBridgeOrder` | `number` | `5100` | `chara-v2:memory-bridge` 排序值 |
| `lorebookOrder` | `number` | `10250` | `chara-v2:lorebook-dynamic` 排序值 |
| `envContextOrder` | `number` | `10260` | `chara-v2:env-context` 排序值 |
| `guardrailsOrder` | `number` | `10300` | `chara-v2:guardrails` 排序值 |
| `dynamicChannel` | `'section' \| 'context'` | `'section'` | 动态世界书与环境上下文注入通道（`context` 将包裹在 `<chara_transient_context>` 中） |
| `enableDynamicLorebook` | `boolean` | `true` | 是否启用动态世界书匹配 |
| `maxScanDepth` | `number` | `50` | 最多扫描的最近对话消息条数（与卡内 `scan_depth` 取较小值） |
| `tokenBudgetOverride` | `number?` | `undefined` | 覆写世界书 Token 预算（默认读卡内 `token_budget`，缺省 `1200`） |
| `recursiveScanning` | `boolean` | `false` | 开启递归扫描（卡内 `recursive_scanning: true` 也会启用） |
| `maxRecursionDepth` | `number` | `2` | 递归扫描最大轮数（上限 `10`） |
| `tokenEstimator` | `{ cjk, other }` | `{ cjk: 0.75, other: 0.35 }` | 零依赖 Token 估算系数 |
| `styleAnchor` | `string` | `''` | 追加在 `post_history_instructions` 之后的尾端风格提醒 |
| `guardrailsDisableIfEmpty` | `boolean` | `true` | 原卡后置指令与 `styleAnchor` 均为空时不输出护栏段 |
| `enableMemoryBridge` | `boolean` | `true` | 是否注入长期记忆无痕融合指引 |
| `memoryBridgePrompt` | `string` | （内置默认） | 自定义记忆桥接文案 |
| `enableEnvContext` | `boolean` | `false` | 是否注入粗粒度日期/时段/季节/互动间隔参考 |
| `timezone` | `string` | 本地时区 | IANA 时区名（如 `'Asia/Shanghai'`） |
| `weatherFilePath` | `string?` | `undefined` | 可选外部天气摘要文件路径（JSON 或纯文本首行，惰性只读） |
| `debug` | `boolean` | `false` | 输出详细调试日志（未支持宏、世界书命中变化等） |

---

## 斜杠指令与无头 API

### 内置斜杠指令（宿主启用 `commands` 服务时自动注册）

- `/chara-status`：输出当前加载的角色卡名、版本、文件路径与 `mtime`、`core#<hash>`（用于核验静态前缀缓存稳定性）、各分段估算 Token、附加世界书/天气状态以及最近一次动态世界书扫描命中详情。指令记录仅落日志，不进入模型对话表面。
- `/chara-greeting [index | random | list]`：从当前卡片的 `first_mes` + `alternate_greetings` 中预览随机开场白、指定索引开场白或列出全部摘要。

### 导出 API（供外部脚本或 IM 适配器复用）

```ts
import { CharaEngine, pickGreeting, formatDiagnostics, extractPngCardJson } from 'dsh-plugin-chara-v2'
```

---

## 开发与校验

要求 **Node.js >= 22**（零测试框架依赖，使用内置 `node:test`）：

```bash
npm install
npm test          # 运行全部单元测试与宿主集成测试
npm run typecheck # tsc --noEmit 类型检查
npm run build     # esbuild 打包 -> dist/index.js
npm run check     # 校验 dist/index.js (< 50 KB、仅 node:* import、无原生依赖、无 fs.watch、dependencies 为空)
npm run verify    # 顺序执行 typecheck + test + build + check
```

> **提示**：由于仓库直接跟踪预构建产物 `dist/index.js` 以支持免编译 GitHub 安装，修改 `src/` 后请务必执行 `npm run verify` 同步更新 `dist/index.js`。

---

## License

[MIT](./LICENSE)
