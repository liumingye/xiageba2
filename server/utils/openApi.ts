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

/** 开放 API 允许的分享链接最大长度 */
const MAX_OPEN_URL_LENGTH = 500;

/** 开放 API 的资源 ID 上限（站内 ID 为 24 位） */
const MAX_OPEN_ID_LENGTH = 64;

/** 开放 API 单次检测允许的链接数上限，与站内一致 */
const MAX_OPEN_CHECK_LINKS = 20;

/**
 * 校验开放 API 传入的明文分享链接：必须是 http(s) 绝对地址且有长度上限。
 * 不做网盘域名白名单判断 —— 那属于转存层（transferShareUrl）的职责，
 * 这里只拦掉明显不是链接的输入，避免把超长垃圾塞进缓存键。
 */
export const parseOpenShareUrl = (value: unknown): string => {
  const url = String(value ?? "").trim();
  if (!url) {
    throw createError({ statusCode: 400, message: "缺少参数 url 或 id" });
  }
  if (url.length > MAX_OPEN_URL_LENGTH) {
    throw createError({
      statusCode: 400,
      message: `链接长度不能超过 ${MAX_OPEN_URL_LENGTH} 个字符`,
    });
  }
  if (!/^https?:\/\//i.test(url)) {
    throw createError({
      statusCode: 400,
      message: "url 必须是 http(s) 开头的明文分享链接",
    });
  }
  return url;
};

/**
 * 解析开放 API 的「url 或 id 二选一」参数。
 * 两者都缺或都传都返回 400 —— 与站内接口的语义保持一致。
 */
export const parseOpenUrlOrId = (input: {
  url?: unknown;
  id?: unknown;
}): { url?: string; id?: string } => {
  const rawUrl =
    input.url === undefined || input.url === null ? "" : String(input.url).trim();
  const rawId =
    input.id === undefined || input.id === null ? "" : String(input.id).trim();

  if (!rawUrl && !rawId) {
    throw createError({ statusCode: 400, message: "缺少参数 url 或 id" });
  }
  if (rawUrl && rawId) {
    throw createError({ statusCode: 400, message: "url 与 id 只能传一个" });
  }
  if (rawId.length > MAX_OPEN_ID_LENGTH) {
    throw createError({
      statusCode: 400,
      message: `id 长度不能超过 ${MAX_OPEN_ID_LENGTH} 个字符`,
    });
  }

  return rawId ? { id: rawId } : { url: parseOpenShareUrl(rawUrl) };
};

/**
 * 解析 POST /api/open/source/check 请求体。
 *
 * ids 与 urls 至少给一个；元素必须是非空字符串且有长度上限，
 * 数量超限直接 400（不做静默截断，调用方需要明确知道自己的请求被拒）。
 */
export const parseOpenCheckBody = (
  body: unknown,
): { ids?: string[]; urls?: string[] } => {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw createError({ statusCode: 400, message: "请求体须为 JSON 对象" });
  }
  const { ids, urls } = body as Record<string, unknown>;

  const readList = (value: unknown, label: "id" | "url"): string[] => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) {
      throw createError({ statusCode: 400, message: `${label}s 必须是数组` });
    }
    if (value.length > MAX_OPEN_CHECK_LINKS) {
      throw createError({
        statusCode: 400,
        message: `请求检测链接过多，单次最多 ${MAX_OPEN_CHECK_LINKS} 个`,
      });
    }
    return value.map((item) => {
      if (typeof item !== "string" || !item.trim()) {
        throw createError({
          statusCode: 400,
          message: `${label}s 中存在空值或非字符串项`,
        });
      }
      const text = item.trim();
      if (text.length > MAX_OPEN_URL_LENGTH) {
        throw createError({
          statusCode: 400,
          message: `${label} 长度不能超过 ${MAX_OPEN_URL_LENGTH} 个字符`,
        });
      }
      return text;
    });
  };

  const idList = readList(ids, "id");
  const urlList = readList(urls, "url");

  if (idList.length === 0 && urlList.length === 0) {
    throw createError({ statusCode: 400, message: "缺少参数 ids 或 urls" });
  }
  if (idList.length > 0 && urlList.length > 0) {
    throw createError({ statusCode: 400, message: "ids 与 urls 只能传一个" });
  }

  return idList.length > 0 ? { ids: idList } : { urls: urlList };
};
