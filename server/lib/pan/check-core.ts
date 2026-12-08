/**
 * 链接有效性检测核心链路（站内 /api/source/check 与开放 /api/open/source/check 共用）。
 *
 * 站内传入的 urls 是 AES 密文（前端回传），开放 API 传入明文分享链接；
 * 两者靠 decryptUrls / urlKeyPrefix 两个可选项区分，缓存读写与批量化解密逻辑只此一份。
 *
 * 本模块不 import h3，只依赖 Nitro 自动导入的全局符号（createError）。
 */
import { prisma } from "#server/lib/prisma";
import { getRedisCacheMany, setRedisCacheMany } from "#server/lib/redis";
import {
  resolveLinkStatus,
  submitCheckRequest,
  type PanCheckLinkStatus,
} from "#server/lib/pan-check";

/** 有效链接状态缓存 2 小时（key 为调用方传入的原始标识：id 或 url） */
const LINK_STATUS_CACHE_TTL = 60 * 60 * 2;

/** 单次请求允许检测的最大链接数 */
export const MAX_CHECK_LINKS = 20;

const ID_CACHE_PREFIX = "pancheck:status:id:";
const DEFAULT_URL_CACHE_PREFIX = "pancheck:status:url:";

/** 取出数组中的字符串项，过滤掉 null / 对象等脏数据并去重 */
export const sanitizeCheckInputs = (input: unknown): string[] => {
  if (!Array.isArray(input)) return [];
  return [
    ...new Set(
      input.filter((v): v is string => typeof v === "string" && v.length > 0),
    ),
  ];
};

export interface CheckCoreInput {
  /** 资源 ID 列表 */
  ids?: unknown;
  /** 链接标识列表：站内为 AES 密文，开放 API 为明文分享链接 */
  urls?: unknown;
  /** 批量解密实现；省略表示 urls 已是明文 */
  decryptUrls?: (ciphers: string[]) => Promise<(string | null)[]>;
  /** url 缓存键前缀，开放 API 用独立命名空间避免与站内密文键混淆 */
  urlKeyPrefix?: string;
}

export interface CheckCoreResult {
  success: boolean;
  statuses?: Record<string, PanCheckLinkStatus>;
  server_id?: number;
  message?: string;
}

/**
 * 批量检测链接有效性。
 *
 * 🔒 数量上限必须在任何昂贵操作（读缓存 / 查库 / 解密）之前拦掉：
 * 否则攻击者 POST 一万个 id 就能打出上万次 Redis GET + 一条万元素的 IN 查询
 * + 上万次 AES 解密。
 */
export async function resolveCheck(input: CheckCoreInput): Promise<CheckCoreResult> {
  const { decryptUrls, urlKeyPrefix = DEFAULT_URL_CACHE_PREFIX } = input;

  const idInputs = sanitizeCheckInputs(input.ids);
  const urlInputs = sanitizeCheckInputs(input.urls);
  const idCacheKey = (id: string) => `${ID_CACHE_PREFIX}${id}`;
  const urlCacheKey = (url: string) => `${urlKeyPrefix}${url}`;

  const primary = idInputs.length > 0 ? idInputs : urlInputs;
  if (primary.length > MAX_CHECK_LINKS) {
    return {
      success: false,
      message: `请求检测链接过多，单次最多 ${MAX_CHECK_LINKS} 个`,
    };
  }

  // 按原始标识回填检测状态，调用方可直接按 id/url 取值
  const statuses: Record<string, PanCheckLinkStatus> = {};

  // 待检测的链接：[真实网盘链接, 调用方传入的原始标识（id 或 url）, 缓存 key]
  const pendingCheck: [string, string, string][] = [];

  if (idInputs.length > 0) {
    // 一次 mget 读全部缓存，命中 valid 的 id 无需查库
    const cachedList = await getRedisCacheMany<PanCheckLinkStatus>(
      idInputs.map(idCacheKey),
    );
    const missedIds = idInputs.filter((id, i) => {
      if (cachedList[i] === "valid") {
        statuses[id] = "valid";
        return false;
      }
      return true;
    });

    if (missedIds.length > 0) {
      // 从数据库查询 URL
      const sources = await prisma.source.findMany({
        where: { id: { in: missedIds } },
        select: { id: true, url: true },
      });
      for (const s of sources) {
        if (s.url) {
          pendingCheck.push([s.url, s.id, idCacheKey(s.id)]);
        }
      }
    }
  } else if (urlInputs.length > 0) {
    // 一次 mget 读全部缓存，命中 valid 的 url 无需解密
    const cachedList = await getRedisCacheMany<PanCheckLinkStatus>(
      urlInputs.map(urlCacheKey),
    );
    const missedUrls = urlInputs.filter((u, i) => {
      if (cachedList[i] === "valid") {
        statuses[u] = "valid";
        return false;
      }
      return true;
    });

    if (missedUrls.length > 0) {
      if (decryptUrls) {
        // 批量解密只准备一次 AES 密钥材料，逐个 decryptUrl 会重复 N 次 importKey
        const decryptedList = await decryptUrls(missedUrls);
        missedUrls.forEach((u, i) => {
          const decrypted = decryptedList[i];
          if (decrypted) {
            pendingCheck.push([decrypted, u, urlCacheKey(u)]);
          }
        });
      } else {
        // 开放 API：urls 已是明文，无需解密
        for (const u of missedUrls) {
          pendingCheck.push([u, u, urlCacheKey(u)]);
        }
      }
    }
  }

  // 兜底校验（上面已按输入量拦截，正常不会触发）
  if (Object.keys(statuses).length + pendingCheck.length > MAX_CHECK_LINKS) {
    return { success: false, message: "请求检测链接过多" };
  }

  if (Object.keys(statuses).length === 0 && pendingCheck.length === 0) {
    return { success: false, message: "没有有效的链接" };
  }

  let serverId: number | undefined;

  if (pendingCheck.length > 0) {
    // PanCheck 现在同步返回检测结果，无需异步任务与轮询
    const result = await submitCheckRequest(pendingCheck.map(([url]) => url));
    if (!result) {
      // 缓存未命中的部分检测失败；若全部命中缓存则仍返回成功
      if (Object.keys(statuses).length === 0) {
        return { success: false, message: "检测失败或未配置 PanCheck 服务" };
      }
      return {
        success: true,
        statuses,
        message: "部分链接检测失败或未配置 PanCheck 服务",
      };
    }

    serverId = result.server_id;

    // 仅缓存有效链接，失效链接不缓存以便下次重新检测
    const cacheEntries: {
      key: string;
      value: PanCheckLinkStatus;
      ttlSeconds: number;
    }[] = [];

    for (const [link, key, cacheKey] of pendingCheck) {
      const status = resolveLinkStatus(link, result);
      statuses[key] = status;
      if (status === "valid") {
        cacheEntries.push({
          key: cacheKey,
          value: status,
          ttlSeconds: LINK_STATUS_CACHE_TTL,
        });
      }
    }

    // 一次 pipeline 提交，避免逐个 setRedisCache 的 N 次 RTT
    if (cacheEntries.length > 0) {
      await setRedisCacheMany(cacheEntries);
    }
  }

  return {
    success: true,
    statuses,
    server_id: serverId,
  };
}
