# DSH-GO 移动端部署指南

本指南介绍如何在 **`DSH-GO` Remote Mode** 与 **`DSH-GO` Local Mode（Android PRoot `arm64-v8a`）** 中部署和验证 `dsh-plugin-chara-v2`。

---

## 一、`DSH-GO` Remote Mode（手机连接远端桌面 / 服务器 DSH）

`DSH-GO` Remote Mode 原生通过 **SSH 连接** 或 **`ds-harness-remote`** 对接远端宿主（不直接填写裸 HTTP IP/端口），非常适合复用桌面/服务器上的完整 Profile（含长期记忆插件、完整工具链与角色卡目录）。

### 1. 远端宿主准备

1. 在桌面或服务器上的目标 Profile（例如 `companion`）中安装并配置好 `dsh-plugin-chara-v2`（见 [README.md](../README.md#快速安装)）。
2. 通过 `DSH-GO` 支持的 **SSH** 或 **`ds-harness-remote`** 方式建立与远端宿主的连接，并选择已配置 `chara-v2` 的 Profile。

### 2. 移动端快速自检

1. 在 `DSH-GO` 中新建一个空白会话，发送 `/chara-status`，确认返回角色名称、版本与 `core#<12位哈希>`。
2. 发送首句测试对话，确认第一轮即命中人设与对应动态世界书，再执行 `/chara-status` 核对 `last scan` 命中条数。

---

## 二、`DSH-GO` Local Mode（Android PRoot `arm64-v8a` 本地运行）

`dsh-plugin-chara-v2` 运行期零外部依赖、零原生 C++ 模块、不依赖 `fs.watch`，单文件打包体积极小（`< 50 KB`），可直接运行于 Android PRoot ARM64 环境。

### 方式 A：通过 GitHub 安装（推荐，便于后续升级）

仓库已内建构建好的纯 JS 单文件 `dist/index.js` 且无需运行 `prepare` 构建脚本，因此安装过程不需要下载 `esbuild` 二进制，也不触发 `allowBuilds` 拦截：

```bash
# 在 PRoot 内为指定 Profile 安装
dsh plugin --profile companion add github:lunaria-atelier/dsh-plugin-chara-v2
```

安装完成后，在 DSH 设置界面填入 `cardPath`，或在 `~/.dsh/profiles/companion/cordis.patch.yml` 中覆写 `- id: chara-v2` 配置项即可。

### 方式 B：单文件直接下载 / 拷贝（免包管理器）

只需将 `dist/index.js` 与角色卡文件（`.json` 或 `.png`）放入 PRoot 目录：

```bash
mkdir -p ~/.dsh/plugins/dsh-plugin-chara-v2 ~/.dsh/chara-data/card

# 从 GitHub 获取单文件产物
curl -fsSL https://raw.githubusercontent.com/lunaria-atelier/dsh-plugin-chara-v2/main/dist/index.js \
  -o ~/.dsh/plugins/dsh-plugin-chara-v2/index.js
```

随后参考 [cordis.patch.dsh-go-local.yml](./cordis.patch.dsh-go-local.yml) 配置你的 Profile `cordis.patch.yml`，将 `name` 改为实际绝对 `file://` 路径（先执行 `echo $HOME` 确认是否为 `/root`；Cordis Loader 不会展开 `~`）。

> **Android 文件系统提示**：建议将角色卡及附加世界书放在 PRoot 内部目录（如 `$HOME/.dsh/chara-data/`），尽量避免放在 `/sdcard`（FAT/FUSE 挂载的 `mtime` 粒度可能为 2 秒，同字节长度的连续快速修改可能需间隔 2 秒才被 `stat` 感知）。

### 3. Local Mode 验收清单

1. **零依赖冷启动**：启动 `DSH-GO` Local Mode，输入 `/chara-status` 确认看到角色名与 `core#<哈希>`，且无模块缺失或原生编译报错。
2. **首轮人设与动态世界书**：新建会话发送包含世界书关键词的消息，检查人设与 `/chara-status` 中的 `last scan` 命中结果。
3. **惰性热重载（不重启进程）**：直接编辑卡片 JSON / 附加世界书 / 天气文件并保存，不重启 `DSH-GO` 直接发送下一条消息，确认 `core#<哈希>` 或动态内容立即更新。
4. **强杀冷恢复**：在 Android 后台强行停止 `DSH-GO` 后重新打开，因本插件不在磁盘写入任何缓存或数据库，冷启动应零报错立即恢复。
