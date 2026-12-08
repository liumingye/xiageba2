import { decryptUrls } from "#server/lib/crypto";
import { resolveCheck } from "#server/lib/pan/check-core";

export default defineEventHandler(async (event) => {
  if (event.method !== "POST") {
    throw createError({ statusCode: 405, message: "不支持的请求方法" });
  }

  const body = await readBody(event);
  const { ids, urls } = body || {};

  // 检测链路（数量上限 → 批量读缓存 → 批量解密 → PanCheck）在 pan/check-core，与开放 API 共用
  const result = await resolveCheck({ ids, urls, decryptUrls });

  event.headers.set("cache-control", "no-cache");

  return result;
});
