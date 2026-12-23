# Becoming · 0.1.0

一个帮助用户认识自己、探索人生意义、成为自己想成为的人的 AI 伙伴。

**0.1 是已验收的基础智能体与 AI 好友产品原型。** 当前主线为本地优先、单用户的 Node Agent + Python 模型网关 + Web 交互；后续面向用户的具体功能逐步开发，不重复建设智能体底座。

## 当前能力

- AI 对话：长期会话、自然交流、流式回复、历史搜索、停止和重试；三个模块内均可随时打开。
- 未来：人生意义探索、目标创建与推进、行动和反思记录。
- 现在：自我认识对话入口、AI 辅助学习、可独立使用的呼吸觉察练习。
- 过去：学习、修炼、目标成长与人生意义探索记录，并可由用户触发 AI 历史分析。支持近 7 天或近 30 天的有边界回看，开始前可以展开核对将要带入的记录，回看不会自动检索其他长期记忆，用户可以把回应留存为阶段回顾，也可以在愿意时把认可的方向整理成一次可调整的小尝试。
- 长期记忆、基于证据且可修订的动态个人理解、通用工具调用及图表/关系图；图片生成需要另行配置。

当前仍不包含传统任务管理系统、主动提醒、账号计费或云同步；学习与冥想功能是可实际使用的初版体验，后续根据真实使用反馈完善。

## 快速启动

需要 Python 3.11+、Node.js 22.13+。从仓库根目录执行：

终端 1（PowerShell 环境变量使用 `$env:名称="值"`）：

```bash
python -m pip install -e . httpx
export BECOMING_BASE_URL="https://api.openai.com/v1"
export BECOMING_API_KEY="your-provider-key"
export BECOMING_MODEL="your-model"
python -m uvicorn server.app:app --host 127.0.0.1 --port 8000
```

终端 2：

```bash
npm --prefix agent-runtime start
```

打开 http://127.0.0.1:4310 。Python 只负责转发模型请求；Node 负责 Agent、本地 SQLite 和 Web 服务。默认本地数据库为 `data/agent-local.sqlite3`，旧 Python 数据库不自动迁移。不要提交密钥、真实对话或数据库。当前未实现公网用户鉴权，不应将服务暴露到公网。

## 测试与资料

```bash
npm --prefix agent-runtime test
npm --prefix agent-runtime run test:effects
python -m unittest discover -s tests -v
python -m unittest server.test_gateway -v
python server/smoke_local.py
```

- [0.1.0 版本记录与已知边界](docs/release-0.1.0.md)
- [Node 运行方式与迁移说明](docs/local-agent-web.md)
- [AI 好友 Web](docs/ai-friend-web-v1.md)
- [未来 / 现在 / 过去产品初版](docs/past-present-future-v1.md)
- [人生意义探索](docs/meaning-design-entry-v1.md)
- [智能体能力](docs/agent-capabilities.md)
- [真实模型验收](docs/node-agent-acceptance-2026-11-27.md)
- [测试约定](docs/testing.md)

原 Python CLI/API 保留为历史研究和行为回归参考，不是本版本的主运行入口。真实模型评测按需手动执行，不作为日常 CI 的付费调用。

## 开发原则

从用户的真实需求出发建设产品功能；智能体内部记忆、证据与推断服务于自然交流，而非要求用户维护 AI 画像。以用户自主选择为先，不把成长等同于任务完成率。不进行心理诊断，不制造依赖。基础智能体的质量随真实产品场景逐步完善。
