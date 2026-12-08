import {
  isSearchKeywordTooLong,
  MAX_SEARCH_KEYWORD_LENGTH,
  webSearchConcurrent,
} from "#server/lib/webSearch";
import type { WebSearchResult } from "#server/lib/webSearch";
import {
  automaton_websearch_filter_keywords,
  SimpleAC,
} from "#server/lib/simpleAC";
import { decryptUrls } from "#server/lib/crypto";

const filterSearchResults = (
  items: WebSearchResult[],
  automaton: SimpleAC | null,
): WebSearchResult[] => {
  if (!automaton) return items;
  return items.filter((item) => {
    const haystack = item.title || "";
    return !automaton.hasMatch(haystack);
  });
};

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
 *
 * 帧格式：{ type: "start", keyword } / { type: "result", data } /
 * { type: "done", count } / { type: "error", message }
 */
export default defineEventHandler(async (event) => {
  const query = getQuery(event);
  const title = String(query.q ?? "").trim();

  if (!title) {
    throw createError({ statusCode: 400, message: "缺少搜索关键词 q" });
  }

  const keyword = title.replace(/"/g, "").trim();

  setHeader(event, "Content-Type", "text/event-stream");
  setHeader(event, "Cache-Control", "no-cache");
  setHeader(event, "Connection", "keep-alive");

  const nodeRes = event.node.res;
  nodeRes.statusCode = 200;

  const send = (data: any) => {
    nodeRes.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  send({ type: "start", keyword });

  // EventSource 拿不到非 200 响应的错误信息，超长要用流里的 error 帧告知调用方
  if (isSearchKeywordTooLong(keyword)) {
    send({
      type: "error",
      message: `关键词过长，最多 ${MAX_SEARCH_KEYWORD_LENGTH} 个字符`,
    });
    nodeRes.end();
    return;
  }

  // 解密是异步的：回调里只能拿到 Promise，必须全部收齐再发 done / 关流，
  // 否则 finally 的 nodeRes.end() 会抢在 result 帧之前把连接关掉。
  const pendingFlushes: Promise<void>[] = [];

  try {
    // 使用并发搜索，实时返回结果
    const totalCount = await webSearchConcurrent(keyword, (results) => {
      // 应用过滤词过滤（与站内一致）
      const filteredItems = filterSearchResults(
        results,
        automaton_websearch_filter_keywords,
      );
      if (filteredItems.length === 0) return;

      pendingFlushes.push(
        toPlainResults(filteredItems).then((plainItems) => {
          for (const item of plainItems) {
            send({ type: "result", data: item });
          }
        }),
      );
    });

    await Promise.all(pendingFlushes);
    send({ type: "done", count: totalCount });
  } catch (err: any) {
    send({ type: "error", message: err.message || "搜索失败" });
  } finally {
    nodeRes.end();
  }
});
