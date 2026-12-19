import { dbPool, prisma } from "#server/lib/prisma";
import { getConfigValue } from "#server/lib/config-cache";
import { getStorageType } from "#shared/utils";
import { LATEST_PER_CATEGORY } from "#server/lib/category/pagination";

/**
 * 一次 LATERAL 查询取回「每个可见分类的最新 N 条」+「全局最新 N 条」。
 *
 * 旧实现是 N+1：12 个分类各发一条 findMany，再加一条全局查询，共 13 条 SQL。
 * 每条 SQL 单独只要 ~0.05ms，但 13 个连接争抢 15 连接的共享池，
 * 并发下首页这一项就把池吃满（实测 C=20 时 p50 71ms / 259 rps）。
 * LATERAL 让 PG 在服务端做 12 次索引下探，网络往返与连接占用都降到 1 次。
 *
 * **不要在外层加 ORDER BY**：LATERAL 子查询的 `ORDER BY createdAt DESC LIMIT`
 * 走的是 Source_cid_createdAt_idx，输出顺序（含同时间戳时按 TID 的次序）
 * 与旧版 Prisma findMany 完全一致。外层再排一次，qsort 不稳定会把同时间戳
 * 的并列项打乱，导致响应逐字节比对失败。分类顺序由 JS 按 Prisma 的
 * categories 数组还原。
 */
const LATEST_SQL = `
SELECT c.id AS cid, s.id, s.title, s.url, s."createdAt"
FROM "Category" c
CROSS JOIN LATERAL (
  SELECT id, title, url, "createdAt"
  FROM "Source"
  WHERE cid = c.id AND status = 1
  ORDER BY "createdAt" DESC
  LIMIT $1
) s
WHERE c."isShow" = true

UNION ALL

SELECT 0 AS cid, g.id, g.title, g.url, g."createdAt"
FROM (
  SELECT id, title, url, "createdAt"
  FROM "Source"
  WHERE status = 1
  ORDER BY "createdAt" DESC
  LIMIT $1
) g`;

interface LatestRow {
  cid: number;
  id: string;
  title: string;
  url: string;
  createdAt: Date;
}

const listCategories = () =>
  prisma.category.findMany({
    where: { isShow: true },
    select: { id: true, name: true, image: true },
    orderBy: [{ sort: "asc" }, { id: "asc" }],
  });

export default defineCachedEventHandler(
  async (event) => {
    const withLatest = getQuery(event).withLatest === "true";

    if (!withLatest) {
      return { data: await listCategories() };
    }

    const [categories, { rows }, showLatest] = await Promise.all([
      listCategories(),
      dbPool.query<LatestRow>(LATEST_SQL, [LATEST_PER_CATEGORY]),
      getConfigValue("category_show_latest"),
    ]);

    const grouped = new Map<number, { id: string; title: string; type: string; createdAt: Date }[]>();
    for (const row of rows) {
      const list = grouped.get(row.cid) ?? [];
      list.push({
        id: row.id,
        title: row.title,
        type: getStorageType(row.url),
        createdAt: row.createdAt,
      });
      grouped.set(row.cid, list);
    }

    const data = categories.map((cat) => ({
      ...cat,
      latest: grouped.get(cat.id) ?? [],
    }));

    // 在最前面插入"最新资源"（不按分类筛选，全局最新 13 条）。
    // 后台分类管理的「显示最新资源」开关写 category_show_latest；
    // 键不存在 / 空串按显示处理，保持历史默认行为。
    if (showLatest !== "false") {
      data.unshift({
        id: 0,
        name: "最新资源",
        image: "",
        sort: -1,
        latest: grouped.get(0) ?? [],
      } as any);
    }

    return { data };
  },
  {
    // 旧实现完全没有缓存，首页 SSR 每次都要打 13 条 SQL。
    // 与 /api/category/[id] 保持同一套 30s + SWR 120s 策略。
    name: "api-category-index-v1",
    maxAge: 30,
    staleMaxAge: 120,
    swr: true,
    getKey: (event) =>
      getQuery(event).withLatest === "true" ? "with-latest" : "plain",
  },
);
