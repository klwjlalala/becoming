# 未来 / 现在 / 过去：产品 Web 初版

## 产品结构

Web 产品采用三个明确的一级入口：

- **未来**：人生意义探索、目标管理。目标由用户自由定义，智能体在用户需要时协助分析、规划、推进和调整。
- **现在**：自我认识入口、AI 辅助学习、可独立使用的呼吸觉察练习。当前状态由智能体在自然交流中动态理解，不要求用户每日填报。
- **过去**：学习记录、修炼记录、目标行动与复盘、人生意义探索历史；用户可以提出问题，让智能体结合这些历史记录进行分析。

AI 对话是全局能力，不占用一级导航。用户在任一模块都可以通过顶部入口打开长期对话，再返回当前模块。

## 初版交互范围

### 未来

- 从入口开始或续接人生意义探索；沿用现有独立探索会话。
- 创建、查看、暂停、完成和删除目标。
- 在目标详情中按需添加行动、更新行动状态、保存反思。
- 可将具体目标上下文交给 AI 讨论实现路径；不强制拆分任务、打卡或关联人生意义。

### 现在

- 自我认识提供三个对话入口：性格与行为模式、优势与兴趣、近期状态。它们是对话引导，不是未经讨论就固定实现的测评系统。
- 学习记录保存主题、学习意图、笔记和状态；开始学习会打开全局 AI 对话。
- 呼吸觉察提供 1/3/5/10 分钟的自然呼吸引导。用户可以结束并保存练习，也可以取消不保存；不宣称医疗效果。

### 过去

- 汇总学习记录、呼吸觉察记录、目标及其行动/反思、人生意义探索次数，并以时间顺序呈现最近的笔记和过程片段。
- 学习笔记与学习意图分别展示；目标行动和反思支持展开回看。
- AI 分析由用户明确触发；最近有限数量的相关记录通过本轮隐藏上下文发送到配置的模型服务。用户聊天记录只保存自然语言问题，不保存结构化 JSON 或产品内部任务指令。提示词要求区分事实与推测，不评分、不把缺少记录解释为没有发生。
- 过去页提供近 7 天和近 30 天的「近段时间回看」。系统按用户本地日期范围筛选片段、学习、修炼、人生意义探索和目标记录，目标会保留范围内发生过行动或复盘的条目。用户明确开始后，筛选结果才作为本轮隐藏上下文发送给模型，回应可由用户留存为阶段回顾。没有记录时仍可以开始回看，模型不得把空白解释为没有发生。
- 回看卡片可以展开查看本次会带入的记录摘要，用户可以在开始前核对来源。列表与本轮按类别限制发送的资料保持一致，完整记录仍保留在过去页时间线中。回看不会自动检索其他长期记忆或动态个人理解。
- 在用户至少回应一次回看问题后，最新的回看回应才提供「如果你愿意，整理成一次小尝试」入口。它只请求模型把用户已经认可的方向整理成一个低成本、可调整的验证候选，不会自动创建目标、行动或打卡。模型需要先复述用户的判断并说明不确定性，用户愿意时再继续推进。

## 数据与 API

- 目标、行动和反思继续复用 `agent-runtime/growth.mjs` 的 SQLite GrowthStore。`growth_items` 支持幂等增量扩展选填列 `due_date`（`YYYY-MM-DD` 或空）与 `pinned_today`（今日焦点标记，`0/1`），兼容旧库启动。
- 学习和修炼记录写入现有 Agent SQLite 数据库，由 `Store` 自动创建新表；旧数据库启动时自动建表，不需要数据迁移。
- Node Web API 新增与扩展：
  - `GET /api/future/overview`：一次聚合返回活跃目标（含 `action_total`、`action_done`、`next_action_*` 与维度关联）、按今日焦点与截止日排序的 `next_actions`、`notify_mode='on_change'` 监听任务（含最近执行摘要）及带各维度活跃目标计数的生命罗盘 `compass`/`dimensions`
  - `POST /api/future/draft`：对一句自然语言输入进行轻量拆解，判别 `goal | monitor | vision` 并返回标题、动机、初始步骤、建议提醒或监听草稿；模型不可用/超时/解析失败时无缝降级为确定性规则拆解
  - `GET/POST /api/goals`（`GET` 附带每目标的行动计数与下一步预览）、`GET /api/goals/:id`
  - `POST /api/goals/:id/actions`、`PATCH /api/goals/items/:id`：支持读写 `due_date`（`YYYY-MM-DD`/null）与 `pinned_today`（boolean/0/1）；`POST /api/goals/:id/reflections`、`DELETE /api/goals/items/:id`
  - `GET/POST /api/learning`、`PATCH/DELETE /api/learning/:id`（`PATCH` 支持重命名 `topic`、更新 `intention`/`notes`/`status`）
  - `POST /api/learning/:id/merge-notes`：将对话要点增量去重合并为学习笔记预览（有模型时智能合并，离线自动降级为结构化去重追加）
  - `GET/POST /api/practice`
  - `GET /api/past`，可选 `from=YYYY-MM-DD&to=YYYY-MM-DD&tz_offset=` 返回包含边界日期的筛选快照，已聚合聊聊沉淀的 `chat_archives`
  - `PATCH /api/scheduled-tasks/:id` 兼容编辑 `title`/`name`、`prompt`、`schedule_kind`、`schedule_value`（或具体时间字段）、`notify_mode`、`enabled`
  - 静态资源白名单包含 `/motion.js`（`application/javascript`）与 `/modules.css`（`text/css`）
  - `POST /api/chat/stream` 可选接收 `context: { instruction, data, disable_memory, disable_understanding }`。上下文经过大小和字段校验，只在当前模型调用中加入系统上下文，不写入对话记录，也不会自动延续到下一轮。回看场景可由用户控制是否关闭长期记忆与动态个人理解检索，保证日期范围边界清晰。
- 写请求要求同源 Origin 和 JSON Content-Type；数据存本地 SQLite。默认启用登录鉴权与多用户数据目录隔离（本地单用户开发/回归可设置 `BECOMING_DISABLE_AUTH=1`）。

## 验收与边界

- `agent-runtime/test/product-api.test.mjs` 使用临时数据库和本地模型网关 stub 验证目标、行动、反思、学习、修炼记录及历史聚合的正常路径、无效输入和同源限制。
- `web/product.js` 纳入 Node 语法检查；完整 Node Agent 测试仍通过 `npm --prefix agent-runtime test` 执行。
- 浏览器回归覆盖隐藏上下文、用户可见消息、学习笔记展开保持、过去页学习笔记与时间线展示。
- 该初版提供一个可真实使用的最小闭环，不代表学习课程平台、完整冥想课程、人格测评系统或自动成长分析已经完成。后续应以实际使用反馈决定是否扩展。
