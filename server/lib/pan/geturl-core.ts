/**
 * geturl 核心链路（站内 /api/source/geturl 与开放 /api/open/source/geturl 共用）。
 *
 * 🔒 单飞锁必须放在这一层：站内与开放 API 若是各自一份模块级 Map，
 * 同一条分享链接被两边并发请求时会各转存一次 —— 每次转存都占网盘账号配额，
 * 重复转存既浪费配额也可能触发风控。
 *
 * 本模块只依赖 Nitro 自动导入的全局符号（createError），不显式 import h3，
 * 事件对象类型从 transferShareUrl 的签名反推，避免 vitest 解析不到 h3。
 */
import { prisma } from "#server/lib/prisma";
import { getRedisCache } from "#server/lib/redis";
import { normalizeShareUrl, parseShareUrl } from "#server/lib/pan/share-url";
import { transferShareUrl, type TransferShareUrlResult } from "#server/lib/pan/transfer";
import type { PanType } from "#server/lib/pan/types";

type TransferEvent = Parameters<typeof transferShareUrl>[0];

// 🔒 内存进程锁（单实例高效防并发击穿）
const inflightRequests = new Map<string, Promise<TransferShareUrlResult>>();

export interface GeturlCoreInput {
  /** 明文分享链接（调用方负责解密，核心只做规范化） */
  url?: string;
  /** 资源 ID，与 url 二选一 */
  id?: string;
  /**
   * 转存闸门：返回 false 时不转存，直接回原始链接。
   * 站内用于「每 IP 每天 N 次」限流；开放 API 不传即不限流。
   */
  beforeTransfer?: (type: PanType, sourceUrl: string) => Promise<boolean>;
  /** 转存成功后的回调（站内用于异步累加 IP 计数） */
  afterTransfer?: (type: PanType) => void;
}

export interface GeturlCoreResult {
  url: string;
  cache?: "redis" | "inflight";
}

/**
 * 解析分享链接 / 资源 ID，返回可直接下载的链接。
 *
 * 三级防御顺序不变：Redis 缓存 → 单飞锁 → 写入前二次检查（双检）。
 * 双检与 set() 之间不允许出现任何 await，靠 JS 单线程保证「检查 + 写入」的原子性。
 */
export async function resolveGeturl(
  event: TransferEvent,
  input: GeturlCoreInput,
): Promise<GeturlCoreResult> {
  const { id, beforeTransfer, afterTransfer } = input;
  let sourceUrl = input.url ? normalizeShareUrl(input.url) : "";

  // ⚡ 不管通过 id 还是 url，都映射生成全局唯一的 cacheKey 确保全渠道覆盖
  const cacheKey = id ? `source:id:${id}` : `source:url:${sourceUrl}`;

  // 🚀 一级防御：读取大并发下的分布式 Redis 缓存
  const redisCache = await getRedisCache<string>(cacheKey);
  if (redisCache !== null) {
    return { url: redisCache, cache: "redis" };
  }

  // 🔒 二级防御：并发互斥单飞锁（防止击穿网盘 SDK 和账号限制）
  const inflight = inflightRequests.get(cacheKey);
  if (inflight) {
    // transferShareUrl 解析为 TransferShareUrlResult，必须取出其中的 url 字符串，
    // 否则前端拿到的 data.url 是一个对象，下载弹窗会显示 [object Object]
    const result = await inflight;
    if (result) {
      return { url: result.url, cache: "inflight" };
    }
  }

  if (id) {
    const source = await prisma.source.findUnique({
      select: {
        id: true,
        url: true,
        status: true,
        isSelf: true,
      },
      where: { id },
    });
    if (!source || source.status === 0)
      throw createError({ statusCode: 404, message: "文件不存在或已被删除" });
    if (source.isSelf) {
      return { url: source.url };
    }
    sourceUrl = normalizeShareUrl(source.url);
  }

  if (!sourceUrl) throw createError({ statusCode: 400, message: "链接为空" });

  const { type, fid, passcode } = parseShareUrl(sourceUrl);

  // 🛡️ 调用方闸门（站内为 IP 今日转存限额）：不通过则不再转存，直接返回原始链接
  if (beforeTransfer && !(await beforeTransfer(type, sourceUrl))) {
    return { url: sourceUrl };
  }

  // 🔒 三级防御：写入前的二次检查（双检）
  //
  // 为什么必须有这一步：上面的检查与本处的 set() 之间隔着多个 await
  // （id 分支的 findUnique、以及闸门里的计数查询），每个 await 都会让出
  // 事件循环。并发请求因此会「全部通过上面的检查」，再依次各自上锁，
  // 等于锁完全没生效 —— 同一链接会被并发转存 N 次，白白消耗 N 份网盘 quotas。
  const recheck = inflightRequests.get(cacheKey);
  if (recheck) {
    const result = await recheck;
    if (result) {
      return { url: result.url, cache: "inflight" };
    }
  }

  // 构建核心转存处理链条
  const transferPromise = transferShareUrl(
    event,
    sourceUrl,
    type,
    fid,
    passcode,
    id,
  );

  // 将 Promise 送入全局互斥拦截器（与上面的 recheck 之间无 await）
  inflightRequests.set(cacheKey, transferPromise);

  try {
    const result = await transferPromise;
    afterTransfer?.(type);
    return { url: result.url };
  } finally {
    inflightRequests.delete(cacheKey);
  }
}
