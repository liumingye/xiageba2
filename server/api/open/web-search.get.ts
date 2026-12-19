import { streamWebSearch } from "#server/utils/web-search-sse";
import { decryptUrls } from "#server/lib/crypto";
import type { WebSearchResult } from "#server/lib/web-search";

/**
 * 把搜索结果里的 AES 密文链接还原成明文。
 *
 * webSearchConcurrent 写缓存前统一加密（站内前端需要密文），开放 API 的调用方
 * 拿不到站点密钥，必须由服务端解密后返回。批量解密只准备一次密钥材料。
 */
const toPlainResults = async (
  items: WebSearchResult[],
): Promise<WebSearchResult[]> => {
  if (items.length === 0) return [];
  const plainUrls = await decryptUrls(items.map((item) => item.url));
  return items.flatMap((item, i) => {
    const url = plainUrls[i];
    return url ? [{ ...item, url }] : [];
  });
};

/**
 * GET /api/open/web-search?q=关键词
 *
 * 与站内 /api/other/web_search 同为 SSE 流式，差别只有两点：
 * 1. 鉴权走 API Token（中间件），不做人机验证
 * 2. 结果里的链接解密成明文返回
 */
export default defineEventHandler(async (event) => {
  const query = getQuery(event);
  const title = String(query.q ?? "").trim();

  if (!title) {
    throw createError({ statusCode: 400, message: "缺少搜索关键词 q" });
  }

  await streamWebSearch(event, title.replace(/"/g, "").trim(), toPlainResults);
});
