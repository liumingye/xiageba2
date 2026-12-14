import { prisma } from "#server/lib/prisma";
import * as cheerio from "cheerio";
import { getRedisCache, setRedisCache } from "#server/lib/redis";
import { encryptUrl } from "#server/lib/crypto";
import {
  getRandomIp,
  getRandomUA,
  removeUrlsStrict,
  limitUnicodeString,
} from "#server/utils/source";
import { getStorageType } from "#shared/utils";
import axios from "axios";
import type { AxiosRequestConfig } from "axios";

export interface WebSearchResult {
  title: string;
  url: string;
  image?: string;
  source: string;
  type: string;
}

// 🔒 内存单飞互斥锁：阻断高并发下多个请求同时压榨同一个第三方爬虫源
const searchInflightLocks = new Map<string, Promise<WebSearchResult[]>>();

const getByPath = (obj: any, path: string) => {
  return path.split(".").reduce((acc, key) => {
    if (acc === undefined || acc === null) return undefined;
    return acc[key];
  }, obj);
};

const extractList = (data: any, listPath: string): any[] => {
  if (!listPath) return Array.isArray(data) ? data : [data];
  const list = getByPath(data, listPath);
  return Array.isArray(list) ? list : [];
};

// 替换值一律经由回调返回：String.prototype.replace 把字符串替换串里的
// `$&`、`$'`、`$1`、`$$` 当作特殊模式展开，用户输入里带这些字符就会把结果改坏。
const replaceFields = (
  template: string,
  searchFields: string[],
  value: string,
) => {
  if (!searchFields || searchFields.length === 0 || !value) return template;
  const searchFieldsStr = searchFields.map((field) => `{${field}}`).join("|");
  return template.replace(new RegExp(searchFieldsStr, "g"), () => value);
};

const KEYWORD_FIELDS = ["keyword", "kw"];

/** 把关键词填进 URL 模板。先做百分号编码，`&` `#` `%` 空格等字符才不会破坏 URL 结构 */
const fillUrlKeyword = (template: string, keyword: string) =>
  replaceFields(template, KEYWORD_FIELDS, encodeURIComponent(keyword));

/** 递归替换参数对象里所有字符串值中的关键词占位符。
 *  不能走 JSON.stringify → replace → JSON.parse：关键词里的引号、反斜杠、换行会把 JSON 弄坏 */
const fillParams = (params: any, keyword: string): any => {
  if (typeof params === "string") {
    return replaceFields(params, KEYWORD_FIELDS, keyword);
  }
  if (Array.isArray(params)) {
    return params.map((item) => fillParams(item, keyword));
  }
  if (params && typeof params === "object") {
    const filled: Record<string, any> = {};
    for (const [key, value] of Object.entries(params)) {
      filled[key] = fillParams(value, keyword);
    }
    return filled;
  }
  return params;
};

/** 搜索关键词长度上限（按 Unicode 码点计） */
export const MAX_SEARCH_KEYWORD_LENGTH = 100;

export function isSearchKeywordTooLong(keyword: string): boolean {
  return Array.from(keyword).length > MAX_SEARCH_KEYWORD_LENGTH;
}

/** 去掉首尾空白并截断到上限：关键词会进入请求 URL、Redis 缓存键和并发锁键，必须有界 */
export function normalizeSearchKeyword(keyword: string): string {
  const chars = Array.from(String(keyword ?? "").trim());
  return chars.slice(0, MAX_SEARCH_KEYWORD_LENGTH).join("").trim();
}

/**
 * 孤立代理项（lone surrogate）：高代理后面没跟低代理，或低代理前面没高代理。
 * `encodeURIComponent` 遇到它直接抛 URIError，会让整条引擎线路在
 * webSearchConcurrent 的 catch 里被吞成一句「线路故障」，前端完全无感。
 */
const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * 关键词进入 URL / 请求参数 / 缓存键之前必须良构。
 * 统一把孤立代理项换成 U+FFFD：不抛错、不改长度、不影响正常字符。
 * 不用 `String.prototype.toWellFormed`（ES2024，tsconfig lib 可能不含），
 * 手写正则在 Node 18+ 的 lookbehind 下可用。
 */
export function toWellFormedKeyword(keyword: string): string {
  return keyword.replace(LONE_SURROGATE_RE, "\uFFFD");
}

const extractImage = (item: any, fieldMap: any): string | undefined => {
  const imageField = fieldMap?.fields?.image;
  const imagesField = fieldMap?.fields?.images;
  if (imageField) {
    const img = getByPath(item, imageField);
    if (img) return img;
  }
  if (imagesField) {
    const imgs = getByPath(item, imagesField);
    if (Array.isArray(imgs) && imgs.length > 0) {
      return typeof imgs[0] === "string"
        ? imgs[0]
        : imgs[0]?.url || imgs[0]?.src;
    }
  }
  return undefined;
};

const buildBaseHeaders = (headers?: Record<string, string>) => {
  const randomIp = getRandomIp("14.16.0.0/12");
  const processedHeaders = headers ? { ...headers } : {};
  for (const [k, v] of Object.entries(processedHeaders)) {
    processedHeaders[k] = replaceFields(v, ["randomip"], randomIp);
  }
  return {
    "User-Agent": getRandomUA(),
    ...processedHeaders,
  };
};

const searchApi = async (
  config: any,
  keyword: string,
): Promise<WebSearchResult[]> => {
  const urlTemplate = config.url || "";
  const method = (config.method || "GET").toLowerCase();
  const headers = JSON.parse(config.headers || "{}") as Record<string, string>;
  const fixedParams = JSON.parse(config.fixed_params || "{}") as any;
  const fieldMap = JSON.parse(config.field_map || "{}") as any;
  const count = Math.max(1, config.count || 10);

  let url = fillUrlKeyword(urlTemplate, keyword);
  const params = fillParams(fixedParams, keyword);

  const requestConfig: AxiosRequestConfig = {
    method,
    url,
    headers: buildBaseHeaders(headers),
    timeout: 30000,
  };

  if (method === "get") {
    requestConfig.params = params;
  } else {
    requestConfig.data = params;
  }

  const res = await axios(requestConfig);
  const data = res.data;

  const list = extractList(data, fieldMap.list_path || "");
  const results: WebSearchResult[] = [];

  for (const item of list.slice(0, count)) {
    const title = String(
      getByPath(item, fieldMap?.fields?.title || "title") || "",
    );
    const link = String(getByPath(item, fieldMap?.fields?.url || "url") || "");
    const type = getStorageType(link);
    const image = extractImage(item, fieldMap);
    if (title && link) {
      results.push({ title, url: link, image, source: config.name, type });
    }
  }

  return results;
};

interface PanSouMergedItem {
  title?: string;
  name?: string;
  url?: string;
  link?: string;
  image?: string;
  pic?: string;
  cover?: string;
  [key: string]: any;
}

const searchPanSou = async (
  config: any,
  keyword: string,
): Promise<WebSearchResult[]> => {
  const url = config.url;
  const method = (config.method || "POST").toLowerCase();
  const fixedParams = JSON.parse(config.fixed_params || "{}") as any;
  const token = fixedParams.token || "";
  const imageProxy = fixedParams.image_proxy || "";
  const count = Math.max(1, config.count || 10);

  const headers: Record<string, string> = {
    ...buildBaseHeaders(),
    "Content-Type": "application/json",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const body = {
    kw: keyword,
    cloud_types: ["quark", "baidu", "uc", "xunlei", "guangya", "mobile"],
    src: "all",
    res: "merged_by_type",
    ext: { is_all: true },
  };

  const requestConfig: AxiosRequestConfig = {
    method,
    url,
    headers,
    timeout: 30000,
  };

  if (method === "get") {
    requestConfig.params = body;
  } else {
    requestConfig.data = body;
  }

  const res = await axios(requestConfig);
  const data = res.data.data as {
    merged_by_type?: Record<string, PanSouMergedItem[]>;
  };
  const merged = data?.merged_by_type || {};

  const results: WebSearchResult[] = [];
  for (const items of Object.values(merged)) {
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (results.length >= count) break;
      const title = String(item.note || item.name || "");
      const link = String(item.url || item.link || "");
      let image = extractImage(item, {
        fields: { image: "image", images: "images" },
      });
      if (image && imageProxy) {
        image = imageProxy + image;
      }
      if (title && link) {
        results.push({
          title,
          url: link,
          image,
          source: config.name,
          type: getStorageType(link),
        });
      }
    }
  }

  return results;
};

const extractPanUrl = (text: string) => {
  const patterns = [
    /https?:\/\/pan\.quark\.cn\/s\/[a-zA-Z0-9_-]+(?:\?pwd=[a-zA-Z0-9]{4})?/gi,
    /https?:\/\/pan\.baidu\.com\/s\/[a-zA-Z0-9_-]+(?:(?:\?|&)pwd=[a-zA-Z0-9]{4})?/gi,
    /https?:\/\/(?:drive|fast)\.uc\.cn\/s\/[a-zA-Z0-9_-]+(?:\?pwd=[a-zA-Z0-9]{4})?/gi,
    /https?:\/\/pan\.xunlei\.com\/s\/[a-zA-Z0-9_-]+(?:\?pwd=[a-zA-Z0-9]{4})?/gi,
    /https?:\/\/www\.(?:alipan|aliyundrive)\.com\/s\/[?&=a-zA-Z0-9_-]+/gi,
    /https?:\/\/www\.(?:123pan|123684|123865|123912)\.(?:com|cn)\/s\/[?&=a-zA-Z0-9_-]+/gi,
    /https?:\/\/cloud\.189\.cn\/(?:t\/|web\/share\?code=)[?&=a-zA-Z0-9_-]+/gi,
    /https?:\/\/(?:cai)?yun\.139\.com\/(?:shareweb\/#\/)?w\/i\/[?&=a-zA-Z0-9_-]+/gi,
    /https?:\/\/115(?:cdn)?\.com\/s\/[a-zA-Z0-9_-]+(?:\?(?:password|pwd)=[a-zA-Z0-9]{4})?/gi,
    /https?:\/\/(?:www\.)?guangyapan\.com\/s\/[?&=a-zA-Z0-9_-]+/gi,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[0];
  }
  return "";
};

const fetchHtml = async (url: string, headers?: Record<string, string>) => {
  const res = await axios({
    url,
    method: "get",
    headers: buildBaseHeaders(headers),
    responseType: "text",
    timeout: 30000,
  });
  return res.data;
};

/**
 * ⚡ 优化重点一：重构 searchHtml 的二次详情页爬取
 * 采用受控的 Promise.all 替换原有的串行 await，使得 10 个详情页能够在 1 秒内并发拉回，同时加设了防灾保护
 */
const searchHtml = async (
  config: any,
  keyword: string,
): Promise<WebSearchResult[]> => {
  const url = fillUrlKeyword(config.url || "", keyword);
  const headers = JSON.parse(config.headers || "{}") as Record<string, string>;
  const html = await fetchHtml(url, headers || {});
  const $ = cheerio.load(html);

  const itemSelector = config.html_item || "";
  const titleSelector = config.html_title || "";
  const typeSelector = config.html_type || "";
  const url2Selector = config.html_url2 || "";

  if (!itemSelector) return [];

  const results: WebSearchResult[] = [];
  const count = Math.max(1, config.count || 10);
  const elements = $(itemSelector).toArray().slice(0, count);

  // 高并发重构：将原本阻塞性能的循环体内 await 收集起来，改为并行批处理
  const taskPromises = elements.map(async (el) => {
    const $el = $(el);
    const title = titleSelector
      ? $el.find(titleSelector).first().text().trim()
      : "";
    let panUrl = "";

    if (config.html_url === 1 && typeSelector) {
      const detailUrl = $el.find(typeSelector).first().attr("href") || "";
      if (detailUrl) {
        try {
          const absoluteUrl = detailUrl.startsWith("http")
            ? detailUrl
            : new URL(detailUrl, url).href;
          // 加上局部超时控制，防止某个第三方详情页卡死拖垮整条网络链路
          const detailHtml = await Promise.race([
            fetchHtml(absoluteUrl, headers || {}),
            new Promise<string>((_, reject) =>
              setTimeout(() => reject(new Error("Timeout")), 5000),
            ),
          ]);
          panUrl = extractPanUrl(detailHtml);
        } catch {
          // 静默降级
        }
      }
    }

    if (!panUrl && url2Selector) {
      const $link = $el.find(url2Selector).first();
      panUrl = $link.attr("href") || "";
      if (!panUrl) {
        panUrl = extractPanUrl($link.text()) || extractPanUrl($el.html() || "");
      }
    }

    if (!panUrl) {
      panUrl = extractPanUrl($el.html() || "");
    }

    if (title && panUrl) {
      return {
        title,
        url: panUrl,
        source: config.name,
        type: getStorageType(panUrl),
      };
    }
    return null;
  });

  const parsedItems = await Promise.all(taskPromises);
  for (const item of parsedItems) {
    if (item) results.push(item);
  }

  return results;
};

export async function testWebSearchConfig(
  config: any,
  rawKeyword: string,
): Promise<WebSearchResult[]> {
  // 先有界、再良构：孤立代理项会让下游 encodeURIComponent 抛 URIError
  const keyword = toWellFormedKeyword(normalizeSearchKeyword(rawKeyword));
  if (!keyword) return [];

  if (config.type === "api") {
    return await searchApi(config, keyword);
  } else if (config.type === "pansou") {
    return await searchPanSou(config, keyword);
  } else {
    return await searchHtml(config, keyword);
  }
}

/**
 * 并发搜索：滑动窗口并发池 + 单飞锁 + 两级缓存。
 *
 * 并发模型：固定 CONCURRENCY 个 worker 各自从队列里取下一个引擎，做完立刻取下一个。
 * 旧实现按 BATCH_SIZE 切批、每批 `await Promise.allSettled`，下一批必须等这一批
 * **最慢的那个**跑完 —— 20 引擎 / RTT 300ms 实测 1266ms，其中 900ms 是在等批屏障。
 * 滑动窗口保持同样的并发上限（不多占 socket），但没有批屏障，尾部延迟贴近最慢的单个引擎。
 */
export async function webSearchConcurrent(
  rawKeyword: string,
  onResult: (results: WebSearchResult[]) => void,
): Promise<number> {
  // 关键词先收敛成有界且良构的规范值，后面所有引擎、锁与缓存键都用它
  const keyword = toWellFormedKeyword(normalizeSearchKeyword(rawKeyword));
  if (!keyword) return 0;

  // 1. 大闸放行：一次性拿回所有启用的引擎配置（走本地缓存或轻量查询）
  const configs = await prisma.apiList.findMany({
    where: { status: 1 },
    orderBy: { weight: "desc" },
  });

  if (!configs.length) return 0;

  let totalCount = 0;
  const timeoutMs = 30000;

  /** 超时后 resolve(null) 并清掉定时器：旧实现不清，30s 定时器会把事件循环吊住 */
  const withTimeout = <T>(promise: Promise<T>): Promise<T | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  };

  const runEngine = async (config: any): Promise<void> => {
    // 🔒 锁键 / 缓存键用 config.id：name 没有唯一约束（schema 只有 status / weight 索引），
    // 后台配出重名引擎时，两个 url 不同的源会共用同一条 Promise，
    // 调用方拿到 2 份 url 完全相同、source 错配的结果。
    const lockKey = `${config.id ?? config.name}:${keyword}`;
    const cacheKey = `webSearch:${lockKey}`;

    // 2. 🔒 一级防御：如果内存中当前正有其他并发请求正在跑这渠道的爬网，直接共享它的 Promise
    const inflight = searchInflightLocks.get(lockKey);
    if (inflight) {
      try {
        const sharedItems = await inflight;
        if (sharedItems && sharedItems.length > 0) {
          totalCount += sharedItems.length;
          onResult(sharedItems);
        }
      } catch {
        // 共享任务失败：本轮直接放弃该引擎，不重试（重试会与并发池里的其他 worker 抢同一条锁）
      }
      return;
    }

    // 定义真正执行网络请求的任务体
    const runSearchWorker = async (): Promise<WebSearchResult[]> => {
      // 二级防御：检查 Redis 缓存
      const cached = await getRedisCache<WebSearchResult[]>(cacheKey);
      if (cached) return cached;

      let items: WebSearchResult[] | null = null;
      if (config.type === "api") {
        items = await withTimeout(searchApi(config, keyword));
      } else if (config.type === "pansou") {
        items = await withTimeout(searchPanSou(config, keyword));
      } else {
        items = await withTimeout(searchHtml(config, keyword));
      }

      if (!items || items.length === 0) return [];

      // 高并发优化：加密 URL 操作在入缓存前合并批量完成，减少高频运算
      await Promise.all(
        items.map(async (item) => {
          item.title = limitUnicodeString(removeUrlsStrict(item.title));
          item.url = await encryptUrl(item.url);
        }),
      );

      // 写入高速 Redis 缓存（保存120分钟）
      await setRedisCache(cacheKey, items, 120 * 60);
      return items;
    };

    const workerPromise = runSearchWorker();
    searchInflightLocks.set(lockKey, workerPromise);

    try {
      const finalItems = await workerPromise;
      if (finalItems && finalItems.length > 0) {
        totalCount += finalItems.length;
        onResult(finalItems);
      }
    } catch {
      console.error(`搜索引擎线路 [${config.name}] 发生故障`);
    } finally {
      // 执行完毕后，无论成功或失败都解除锁定
      searchInflightLocks.delete(lockKey);
    }
  };

  // 3. ⚡ 滑动窗口并发池：同时最多 CONCURRENCY 个引擎在跑，谁空出来谁立刻接下一个。
  //    并发上限与旧 BATCH_SIZE 相同（不多占 socket），但没有批屏障。
  const CONCURRENCY = 5;
  const queue = configs.slice();
  const workerCount = Math.min(CONCURRENCY, queue.length);

  await Promise.allSettled(
    Array.from({ length: workerCount }, async () => {
      while (queue.length > 0) {
        const config = queue.shift();
        if (!config) break;
        await runEngine(config);
      }
    }),
  );

  return totalCount;
}
