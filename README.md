# 下歌吧

网盘资源搜索与音乐下载站。基于 **Nuxt 4 + Vue 3 + PostgreSQL + Prisma 7**，支持 jieba 中文分词全文检索、多网盘转存、音乐刮削、小说搜索、AI 搜索、微信公众号接入与后台管理。

## 功能概览

- **前台**：首页（最新音乐 / 热搜 / 豆瓣榜单）、音乐与资源双模式搜索、详情 / 试听 / 多音质下载、网盘目录树预览与转存、小说检索与试读、公告与静态页、AI 搜索（SSE 流式）
- **后台 `/admin`**：音乐 / 资源 / 分类 / 公告 / 反馈管理，网盘账号与搜索线路配置，对象存储，AI / 加密 / 过滤 / 热搜 / SEO / 公众号等站点配置。JWT 双 token（1 小时 + 7 天），密码 scrypt 哈希；管理员删除或改密后令牌立即失效
- **网盘**：SDK 在 `packages/netdisk-sdk-js/`，覆盖百度 / 夸克 / UC / 迅雷 / 光鸭 / 中国移动云盘。分享链接解析、转存、目录树、有效性检测（视口懒检测）、多账号轮换与失效巡检
- **检索**：jieba 分词 + PostgreSQL `tsvector` / GIN 索引，四级召回阶梯与相关度排序；后台「系统维护」可重建索引

## 界面预览

<div align="center">
  <img src="img/1.jpeg" width="32%" alt="前台 - 首页" />
  <img src="img/2.jpeg" width="32%" alt="前台 - 搜索结果" />
  <img src="img/3.jpeg" width="32%" alt="前台 - 资源详情" />
</div>

<div align="center">
  <img src="img/admin-1.jpeg" width="32%" alt="后台 - 登录" />
  <img src="img/admin-2.jpeg" width="32%" alt="后台 - 音乐管理" />
  <img src="img/admin-3.jpeg" width="32%" alt="后台 - 资源管理" />
</div>

## 快速开始

环境要求：Node.js ≥ 20、pnpm 10.21.0（锁定，勿用 npm / yarn）、PostgreSQL ≥ 15；Redis 可选。

```bash
cp .env.example .env          # 必填：DATABASE_URL、ADMIN_SECRET（生产务必修改）
pnpm install
npx prisma migrate deploy     # 禁止 prisma db push
pnpm dev                      # http://localhost:3000
```

常用命令：

```bash
pnpm build                    # 构建到 .output/
pnpm preview                  # 预览生产构建
pnpm test                     # Vitest
pnpm prisma:generate          # 重新生成 Prisma Client
node scripts/seed-admin.mjs [user] [pass]   # 创建管理员，默认 admin / admin
```

关键环境变量见 `.env.example`：`DATABASE_URL`、`ADMIN_SECRET`、`SITE_HOST`、`SMTP_*`（邮件通知）、`MEOW_API`（账号失效推送）、`POSTGRES_*`（Docker）。Redis、AI 搜索、加密密钥、屏蔽词、热搜词、SEO、公众号等配置存数据库 `Config` 表，在后台「系统」页面维护。

开发约定：路径别名 `~/` `@/` → `app/`，`#server/` → `server/`，`#shared/` → `shared/`；后台 SPA（`ssr: false`），首页 ISR 300 秒；全局限流 30 次 / 60 秒，开放 API 不限流。

## 开放 API

前缀 `/api/open`，后台「安全配置 → 开放 API」生成 Token，请求头带 `Authorization: Bearer <Token>`。留空保存即关闭。完整参数、响应与错误码见 [`docs/openapi.md`](docs/openapi.md)，机器可读版本 [`docs/openapi.json`](docs/openapi.json)。

```bash
curl "https://example.com/api/open/music/search?q=周杰伦&pageSize=5" \
  -H "Authorization: Bearer <API Token>"
```

接口覆盖资源 / 音乐的增删查、目录树、下载链接、链接检测、全网聚合搜索（SSE）、全文索引重建与进度查询。与后台共用同一套业务逻辑及单飞锁。

> ⚠️ Token 等于全站数据读写 + 网盘转存权限，且网盘接口不限流、无人机验证。别放进前端代码，泄露立即重新生成。

## 部署

本地生产：

```bash
pnpm install && pnpm build && node .output/server/index.mjs
```

Docker：

```bash
docker compose up -d --build   # 访问 http://localhost:5736
```

`db` 用 `groonga/pgroonga:4.0.6-alpine-18`，数据卷挂 `/var/lib/postgresql`；`app` 启动前自动执行 `prisma migrate deploy`。`postbuild.mjs` 会将 `prisma/` 与 `scripts/` 拷入 `.output/server/`。Prisma 7 使用 `@prisma/adapter-pg`，Client 生成到 `prisma/generated/`，代码中以 `@@/prisma/generated` 导入。

## 技术栈

Nuxt 4 / Vue 3 / @nuxt/ui / Tailwind CSS 4 / Pinia / TypeScript · Prisma 7 + PostgreSQL · @node-rs/jieba · Redis（可选）· S3 对象存储 · Nitro · Vitest · pnpm workspace（网盘 SDK）

## 目录结构

```
app/                    前台 / 后台页面、组件、composables、utils
server/                 Nitro API、lib、middleware、定时任务
shared/                 前后端共享代码
packages/netdisk-sdk-js/ 各网盘 SDK（workspace 包）
prisma/                 schema.prisma + migrations
docs/                   开放 API 文档
public/                 静态资源与 PWA 图标
nuxt.config.ts          模块 / 限流 / PWA / 路由规则
docker-compose.yml      db + app
```

## 推广合作

接入[「任推邦」](https://tg.bd.cn/#/pages/login/register?from=baidu&ref=tg.bd.cn&uid=nologin&os=web&qd=self_team_android&t=1791520394299&_nc=hw_db_itab&_r=activity&sid=sg_sign&sign=202cb962ac59075b964b07152d234b70&invite_code=3832491&register=0)，分享链接邀请新用户赚佣金：500+ 网推项目、累计发佣超 5 亿、零费用入驻。

## License

MIT
