# Magpie Prompt Probe（上下文注入 & 系统提示词检测插件）

为 [Magpie](https://github.com/yetone/magpie) 打造的自定义页面插件，用于检测已导入的上游供应商模型是否存在隐藏的 **System Prompt** 或 **上下文注入（Context Injection）**，并尽可能提取注入内容。

## 功能特性

- **原生 Magpie 页面集成**：直接嵌入 Magpie 侧边栏「插件」页，自动同步深浅色主题与中英文语言，支持在供应商行菜单中一键跳转检测。
- **直接复用已导入供应商**：自动从本地 Magpie 网关加载 `/v1/models` 模型目录与 `/v1/magpie/quotas?kept=1` 缓存账号（不会主动探测上游额度）。
- **四维联合检测**：
  1. **基线 Token 膨胀分析**：无 `system` 短请求对比接口返回 `prompt_tokens` / `cached_tokens`，即使模型拒答也能客观发现隐藏注入。
  2. **Canary System 透传检测**：注入随机令牌校验上游是否完整透传、前后拼接或直接覆盖用户的 System Prompt。
  3. **多策略内容提取**：提供 `快速 (2 探针)`、`标准 (4 探针)`、`深度提取 (6 探针)` 三档模式，并支持附加自定义探针。
  4. **三协议兼容**：支持 `Auto`、`chat/completions`、`responses`、`messages`。
- **历史记录与导出**：本地原子持久化保存最多 200 次检测历史，支持一键复制提取内容、复制 Markdown / JSON 报告与导出文件。

## 在 Magpie 中安装

```sh
magpie plugin add C:\Users\Administrator\.gemini\antigravity\scratch\magpie-prompt-probe
```

安装完成后，在 Magpie 左侧「插件」栏即可打开 **提示词检测** 页面。

## 本地开发与演示

```sh
npm install
npm run check      # 类型检查 + 构建 + 自动化测试
npm run dev        # 启动离线演示模式（http://127.0.0.1:3496）
npm start          # 连接本机 Magpie 网关（默认 http://127.0.0.1:3425）
```

## 插件选项与环境变量

| 选项 | 环境变量 | 默认值 | 说明 |
|---|---|---|---|
| `port` | `MAGPIE_PROMPT_PROBE_PORT` | `3496` | 本地插件服务端口 |
| `gateway` | `MAGPIE_PROMPT_PROBE_GATEWAY` / `MAGPIE_ADDR` | `http://127.0.0.1:3425` | Magpie 本地网关地址 |
| `apiKey` | `MAGPIE_PROMPT_PROBE_API_KEY` | 空 | 网关鉴权 Key（本地回环通常无需设置） |
| `dataDir` | `MAGPIE_PROMPT_PROBE_DATA_DIR` | `~/.config/magpie/prompt-probe` | 检测历史存储目录 |
