import { prisma } from "#server/lib/prisma";
import { getStorageType } from "#shared/utils";
import { truncateString } from "#server/utils/source";
import { TREE_MAX_LINE } from "#server/lib/const";
import {
  MAX_PAGE,
  categoryCacheKey,
  parseCategoryId,
  parsePagination,
  summarizeTotal,
} from "#server/lib/category/pagination";

export default defineCachedEventHandler(
  async (event) => {
    const cid = parseCategoryId(event.context.params?.id);
    if (cid === null) {
      throw createError({ statusCode: 400, message: "无效的分类ID" });
    }

    const query = getQuery(event);
    const { page, pageSize, skip } = parsePagination(query.page, query.pageSize);

    // cid=0 表示不按分类筛选，返回所有资源
    const where = cid === 0 ? { status: 1 } : { cid, status: 1 };

    const cap = MAX_PAGE * pageSize;

    const getTotalCount = async (): Promise<number> => {
      if (cid !== 0) {
        // cid > 0 走分类复合索引；take 把 count 封顶在可访问页数内，
        // 避免全量 count（实测 cid=1 精确 count 300ms，封顶 14ms）。
        return prisma.source.count({ where, take: cap });
      }

      const rows = await prisma.$queryRaw<[{ estimate: bigint }]>`
        SELECT reltuples::bigint AS estimate FROM pg_class WHERE relname = 'Source'`;
      const estimate = Number(rows[0]?.estimate ?? -1);
      // reltuples = -1 表示表从未 ANALYZE（本库就有 4 张这样的表），
      // 此时估计值不可用，退化成和 cid>0 一样的封顶 count，别把 -1 返回给前端。
      return estimate >= 0
        ? estimate
        : prisma.source.count({ where, take: cap });
    };

    const [category, sources, rawTotal] = await Promise.all([
      cid === 0
        ? Promise.resolve({ name: "最新资源" })
        : prisma.category.findUnique({
            where: { id: cid },
            select: { name: true },
          }),
      prisma.source.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: pageSize,
        select: {
          id: true,
          title: true,
          url: true,
          menu: true,
          createdAt: true,
          isSelf: true,
        },
      }),
      getTotalCount(),
    ]);

    if (!category) {
      throw createError({ statusCode: 404, message: "分类不存在" });
    }

    const items = sources.map((item) => ({
      id: item.id,
      title: item.title,
      menu: truncateString(item.menu || "", TREE_MAX_LINE),
      type: getStorageType(item.url),
      createdAt: item.createdAt,
      isSelf: item.isSelf,
    }));

    const { total, totalPages } = summarizeTotal(rawTotal, pageSize);

    return {
      category,
      data: items,
      total,
      page,
      pageSize,
      totalPages,
    };
  },
  {
    name: "api-category-id-v1",
    maxAge: 30,
    staleMaxAge: 120,
    swr: true,
    getKey: (event) => {
      const cid = parseCategoryId(event.context.params?.id);
      const query = getQuery(event);
      const { page, pageSize } = parsePagination(query.page, query.pageSize);
      return categoryCacheKey(cid, page, pageSize);
    },
  },
);
