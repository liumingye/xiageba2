import { resolveCheck } from "#server/lib/pan/check-core";
import { parseOpenCheckBody } from "#server/utils/open-api";

/**
 * POST /api/open/source/check
 *
 * 请求体：{ "ids": ["资源ID"] } 或 { "urls": ["https://pan.quark.cn/s/xxx"] }
 *
 * 与站内 /api/source/check 的差别：
 * - urls 传明文分享链接（站内传 AES 密文），因此无需解密
 * - 缓存键使用独立命名空间，避免与站内密文键互相污染
 *
 * 数量上限（单次 20 条）与批量读缓存 / 批量写缓存逻辑和站内共用（pan/check-core）。
 */
export default defineEventHandler(async (event) => {
  const { ids, urls } = parseOpenCheckBody(await readBody(event));

  const result = await resolveCheck({
    ids,
    urls,
    urlKeyPrefix: "pancheck:open:status:url:",
  });

  event.headers.set("cache-control", "no-cache");

  return result;
});
