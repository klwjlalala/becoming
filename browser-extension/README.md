# Becoming 浏览器助手（Chrome / Chromium MV3 扩展）

复刻 Muse 风格的浏览器协作扩展，直接接入 Becoming 智能体：

- **数据完全同步**：与 Becoming 网页版（默认 `http://127.0.0.1:4310`）共用同一个账号、同一份 SQLite 对话历史、长期记忆、个人理解与成长记录。
- **差异化工具加载**：
  - **网页版（`client_surface: "web"`）**：保持原有网页版全部能力（图表、卡片、插画、归档、记忆、联网检索等），**不加载**浏览器操控工具。
  - **桌面端（`client_surface: "desktop"`）**：启动桌面应用时默认自动在 `http://127.0.0.1:4310` 启动本地服务（端口占用时自动回退可用端口）；保留全部本机文件读写与桌面陪伴工具，且当浏览器扩展已连上桌面端本地服务时自动启用 11 项浏览器操控工具。
  - **浏览器插件侧边栏（`client_surface: "browser_extension"`）**：自动加载 11 项基于 CDP (`chrome.debugger`) 的浏览器操控工具（`browser_list_tabs`、`browser_open_tab`、`browser_switch_tab`、`browser_go_back`、`browser_observe_page`、`browser_click`、`browser_type`、`browser_press_key`、`browser_scroll`、`browser_wait`、`browser_close_tab`），并关闭不适合窄侧边栏的本地文件与重型画布工具。
- **Muse 风格交互与安全边界**：
  - 被控标签页自动归入蓝色 `Becoming` 标签组；
  - 页面注入 Shadow DOM 高亮边框、虚拟点击光标与悬浮「接管控制 / 停止」胶囊条；
  - 每次观察与交互同时提供高清视觉截图 + `active_dialogs` 弹窗提取 + `viewport_text` 可视区文字 + 新标签页自动跟随；
  - 密码、验证码、支付卡等敏感字段自动脱敏并拒绝自动输入；用户一键接管后服务端立即阻断所有写操作。

## 安装与使用（Windows / macOS / Linux 通用）

1. 启动 Becoming 桌面端（`npm --prefix desktop install && npm --prefix desktop start`）或手动启动 Becoming 本地服务（默认 `http://127.0.0.1:4310`）。
2. 在 Chrome / Edge / Chromium 地址栏打开 `chrome://extensions/`（Edge 为 `edge://extensions/`）。
3. 打开右上角 **开发者模式（Developer mode）**。
4. 点击 **加载已解压的扩展程序（Load unpacked）**，选择本仓库的 `browser-extension/` 目录。
5. 点击浏览器右上角 Becoming 图标（或按 `Alt+Shift+B`）打开侧边栏；桌面端本地模式默认免登录自动连上 `http://127.0.0.1:4310`（如果服务端开启了登录鉴权，直接在侧边栏登录即可）。
