# Becoming 本地桌面陪伴助手（Electron V1）

将 Becoming 从网页版聊天助手升级为可常驻本地桌面的个人陪伴助手，支持系统托盘、全局快捷键唤出悬浮快捷陪伴窗、隐私优先的本地活动感知、授权项目工作区进展读取，以及交互式目标推进路线规划。

## 快速启动

前提：Python 3.11+、Node.js 22.13+，根目录已配置模型环境变量（或 `.env.local`）。

```bash
# 1. 安装 Python 依赖（如尚未安装）
.venv/bin/python -m pip install -e . httpx

# 2. 安装桌面端 Electron 依赖（仅需首次）
npm --prefix desktop install

# 3. 一键启动 Becoming 本地桌面陪伴助手（自动拉起 Python 模型网关与本地 Node 运行时）
npm --prefix desktop start
```

- 默认快捷键：`Ctrl+Shift+B`（macOS：`Cmd+Shift+B`）随时唤出/隐藏「快捷陪伴浮窗」。可通过 `BECOMING_DESKTOP_SHORTCUT` 自定义。
- 关闭主窗口时自动最小化至系统托盘继续陪伴；从托盘菜单可随时「复盘我今天做了什么」「帮我规划一个目标」「暂停/恢复桌面活动感知」或彻底退出。

## 新增智能体能力边界

通过现有 `CapabilityRegistry` 接入 4 项本地陪伴能力（不破坏原有记忆、个人理解、成长确认和视觉表达边界）：

| 能力 | 触发方式 | 作用与边界 |
| --- | --- | --- |
| `today_activity_summary` | 常驻可用（只读并发安全） | 读取当日（或指定日期）桌面窗口聚合专注时长、手动打卡记录与 Becoming 内部学习/练习/目标进展；无桌面采样时附明确诚实提示，禁止编造活动 |
| `log_activity_checkin` | 常驻可用 | 记录用户明确汇报的线下/独立活动（如运动、纸质书阅读、线下会议）到当日时间轴 |
| `goal_execution_plan` | 常驻可用（只读并发安全） | 输出分阶段里程碑、交付物、**今日第一步**、**2 分钟反愧疚保底版**与阻力预案的交互式 `goal_plan` 卡片；用户点击卡片按钮确认后才写入成长目标库 |
| `workspace_recent_work` | 按需发现（只读并发安全） | **仅在用户显式授权的本地项目目录内**读取近期修改文件名与近 24 小时 Git 提交标题；自动过滤 `.env*`、私钥、数据库与越界符号链接 |

## 隐私与安全边界

- **本地优先**：所有桌面活动采样仅写入本机 SQLite（`desktop_activity_sessions`），不会在未经用户对话触发时上传给外部模型。
- **双重敏感脱敏**：Electron 采样器与后端接口双重拦截密码管理器（1Password、Bitwarden、KeePass、网银/支付等）、无痕/隐私浏览窗口，并对登录页/含 `token`/`secret`/`sk-` 的窗口标题执行脱敏。
- **隔离的 Electron 进程模型**：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；Renderer 仅通过 `desktop/preload/index.cjs` 访问白名单 IPC；API Key 仅注入 Python 网关子进程，不传给 Node 运行时或渲染进程；后台采样通过进程级随机 `BECOMING_DESKTOP_TOKEN` 鉴权。
- **用户完全掌控**：托盘与「今日动态」面板支持一键暂停/恢复感知、单条删除、清空今日记录，以及增删授权本地项目目录。

## 验证命令

```bash
# 离线功能与边界测试（0 付费额度）
npm --prefix agent-runtime test
npm --prefix agent-runtime run test:effects
npm --prefix desktop test
.venv/bin/python -m unittest discover -s tests -v
.venv/bin/python -m unittest server.test_gateway -v

# 真实 Electron 无头窗口冒烟测试（使用本地桩网关，0 付费额度）
npm --prefix desktop run smoke

# 真实大模型显式能力集成测试（需显式授权并配置 BECOMING_* 环境变量）
.venv/bin/python -m unittest discover -s tests -p 'live_desktop_companion.py' -v
```
