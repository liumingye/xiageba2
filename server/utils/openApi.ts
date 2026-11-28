import type { RebuildTarget } from "#server/lib/rebuild-search";
import { parsePagination } from "#server/utils/admin";

const isRebuildTarget = (value: unknown): value is RebuildTarget =>
  value === "music" || value === "source";

const ALL_REBUILD_TARGETS: RebuildTarget[] = ["music", "source"];

/**
 * 解析 POST /api/open/rebuild-search 请求体。
 * target 省略时同时重建两个目标；all 只认布尔 true（"true" / 1 一律按增量）。
 */
export const parseOpenRebuildBody = (body: unknown) => {
  if (
    body !== undefined &&
    (typeof body !== "object" || body === null || Array.isArray(body))
  ) {
    throw createError({ statusCode: 400, message: "请求体须为 JSON 对象" });
  }
  const { target, all } = (body ?? {}) as Record<string, unknown>;

  if (
    target !== undefined &&
    target !== null &&
    target !== "" &&
    !isRebuildTarget(target)
  ) {
    throw createError({ statusCode: 400, message: "target 仅支持 music 或 source" });
  }

  return {
    targets: isRebuildTarget(target) ? [target] : ALL_REBUILD_TARGETS,
    all: all === true,
  };
};

/** 解析 GET /api/open/rebuild-status 的 target；省略或空串表示查询全部 */
export const parseOpenRebuildTarget = (
  query: Record<string, unknown>,
): RebuildTarget | undefined => {
  const target = query.target;
  if (target === undefined || target === "") return undefined;
  if (!isRebuildTarget(target)) {
    throw createError({ statusCode: 400, message: "target 仅支持 music 或 source" });
  }
  return target;
};

/**
 * 解析开放 API 搜索参数：q 必填且不超过 maxKeywordLength，
 * pageSize 落在 [1, 50]（响应含歌词/目录等宽列，不放开到后台的 100）。
 */
export const parseOpenSearchQuery = (
  query: Record<string, unknown>,
  maxKeywordLength: number,
) => {
  const q = String(query.q ?? "").trim();
  if (!q) {
    throw createError({ statusCode: 400, message: "缺少搜索关键词 q" });
  }
  if (q.length > maxKeywordLength) {
    throw createError({
      statusCode: 400,
      message: `搜索关键词最多 ${maxKeywordLength} 个字符`,
    });
  }

  return {
    q,
    pagination: parsePagination(query, { defaultPageSize: 20, maxPageSize: 50 }),
    cid: Number(query.cid) || null,
  };
};
