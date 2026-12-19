import type { H3Event } from "h3";
import {
  isSearchKeywordTooLong,
  MAX_SEARCH_KEYWORD_LENGTH,
  webSearchConcurrent,
} from "#server/lib/web-search";
import type { WebSearchResult } from "#server/lib/web-search";
import {
  automaton_websearch_filter_keywords,
  SimpleAC,
} from "#server/lib/simple-ac";

/**
 * 网页搜索的 SSE 流式骨架，站内 /api/other/web_search 与开放 /api/open/web-search 共用。
 *
 * 两个端点的差异只有两处，由调用方注入：
 * 1. 关键词的取值参数与报错文案（放在各自 handler 里）
 * 2. transform：出站前对结果做异步加工（开放 API 需要把密文链接还原成明文）
 *
 * 帧格式：{ type: "start", keyword } / { type: "result", data } /
 * { type: "done", count } / { type: "error", message }
 */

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

export async function streamWebSearch(
  event: H3Event,
  keyword: string,
  transform?: (items: WebSearchResult[]) => Promise<WebSearchResult[]>,
): Promise<void> {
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

  // 加工是异步的：回调里只能拿到 Promise，必须全部收齐再发 done / 关流，
  // 否则 finally 的 nodeRes.end() 会抢在 result 帧之前把连接关掉。
  const pendingFlushes: Promise<void>[] = [];

  try {
    // 使用并发搜索，实时返回结果
    const totalCount = await webSearchConcurrent(keyword, (results) => {
      // 应用过滤词过滤（入缓存前过滤，保证缓存干净）
      const filteredItems = filterSearchResults(
        results,
        automaton_websearch_filter_keywords,
      );
      if (filteredItems.length === 0) return;

      pendingFlushes.push(
        (async () => {
          const items = transform
            ? await transform(filteredItems)
            : filteredItems;
          for (const item of items) {
            send({ type: "result", data: item });
          }
        })(),
      );
    });

    await Promise.all(pendingFlushes);
    send({ type: "done", count: totalCount });
  } catch (err: any) {
    send({ type: "error", message: err.message || "搜索失败" });
  } finally {
    nodeRes.end();
  }
}
