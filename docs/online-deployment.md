# Becoming 线上部署指南（云端 Python 后端 + 桌面端下载与更新服务）

本方案采用 **「云端轻量化 Python 服务 + 本地 Electron 桌面陪伴助手」** 架构：

- **线上服务器（仅运行 Python `server/app.py`）**：
  1. 提供带 Bearer Token 鉴权的无状态大模型转发网关（`/v1/llm/*`），上游模型 API Key 严格保存在云端。
  2. 提供桌面端网页下载中心（`/` 与 `/download`）、版本检查接口（`/api/releases/check`）、二进制分发下载（`/releases/files/{version}/{filename}`）与管理员发布接口（`POST /api/releases/publish`）。
- **本地桌面助手（Electron）**：
  - 在任何网络环境下连接你的线上 HTTPS 后端，**无需在本地安装 Python 或配置模型 Key**。
  - 所有对话、记忆、个人理解与桌面活动感知均保存在本机 SQLite，安全可控。
  - 自动/手动检查线上新版本，流式下载并强制校验 SHA-256 完整性。

---

## 方式一：Docker Compose + Caddy 自动 HTTPS（推荐，2 分钟上线）

前提：一台带公网 IP 的 Linux 服务器、一个已解析到该 IP 的域名，以及 Docker / Docker Compose。

```bash
# 1. 拉取仓库
git clone https://github.com/klwjlalala/becoming.git /opt/becoming
cd /opt/becoming

# 2. 生成生产环境变量文件
cp deploy/.env.production.example deploy/.env.production
# 编辑填入：
# - BECOMING_DOMAIN / BECOMING_PUBLIC_BASE_URL
# - BECOMING_BASE_URL / BECOMING_API_KEY / BECOMING_MODEL
# - BECOMING_GATEWAY_TOKEN（客户端连接令牌，建议 openssl rand -hex 24）
# - BECOMING_ADMIN_TOKEN（版本发布令牌，建议 openssl rand -hex 24）
nano deploy/.env.production

# 3. 启动 Python 后端 + Caddy 自动签发 HTTPS 证书
docker compose -f deploy/docker-compose.yml --env-file deploy/.env.production up -d --build
```

验证上线成功：
- 浏览器访问 `https://你的域名/download`（桌面端下载与更新中心）
- 接口探活：`curl https://你的域名/health`

---

## 方式二：Linux VPS 原生部署（systemd + Caddy / Nginx）

```bash
cd /opt/becoming
python3 -m venv .venv
.venv/bin/pip install -e .
cp deploy/.env.production.example deploy/.env.production
# 编辑 deploy/.env.production（设置 BECOMING_RELEASES_DIR=/opt/becoming/data/releases）

sudo cp deploy/becoming-gateway.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now becoming-gateway
```

将 Caddy 或 Nginx 反向代理到 `http://127.0.0.1:8000`（Nginx 需配置 `proxy_buffering off;` 与 `client_max_body_size 512M;` 以保障 SSE 流式输出和大安装包上传）。

---

## 打包并发布新版本到线上下载中心

### 1. 构建桌面端安装包

- **轻量便携包（零额外构建依赖）**：
  ```bash
  npm --prefix desktop run pack:portable
  ```
- **原生安装器（DMG / EXE / AppImage，使用 electron-builder）**：
  ```bash
  npx --prefix desktop electron-builder --config desktop/electron-builder.yml
  ```

### 2. 一键上传发布到线上服务器

```bash
node deploy/publish-release.mjs \
  --file desktop/dist/becoming-desktop-0.2.0-linux-x64.tar.gz \
  --version 0.2.0 \
  --platform linux \
  --arch x64 \
  --notes "新增 Electron 本地陪伴助手、今日活动感知与目标推进路线卡片" \
  --server https://你的域名 \
  --token "$BECOMING_ADMIN_TOKEN"
```

发布后：
- 任意设备打开 `https://你的域名/download` 即可直接下载对应平台安装包并核对 SHA-256。
- 已安装的 Becoming 桌面助手会自动检测到新版本，也可在托盘菜单或「今日动态 → 云端 Python 后端与版本更新」中点击「检查更新 → 下载并校验安装包」。

---

## 安全要点

- **切勿在未设置 `BECOMING_GATEWAY_TOKEN` 时将 Python 后端暴露至公网**，否则任何人都可调用你的上游付费模型。
- `BECOMING_ADMIN_TOKEN` 与 `BECOMING_GATEWAY_TOKEN` 建议分别生成独立随机串，防止客户端令牌被用于覆盖发布包。
- 桌面端强制要求线上地址为 `HTTPS`（仅本地回环允许 `HTTP`），且下载更新包强制校验同源路径与 SHA-256。
