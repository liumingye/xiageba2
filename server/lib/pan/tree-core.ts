/**
 * 目录树核心链路（站内 /api/source/tree 与开放 /api/open/source/tree 共用）。
 *
 * 🔒 单飞锁必须放在这一层：站内与开放 API 各自一份 Map 时，同一目录会被
 * 两边并发递归拉取 N 次，瞬间榨干网盘连接池。
 *
 * 本模块不 import h3，只依赖 Nitro 自动导入的全局符号（createError）。
 */
import { prisma } from "#server/lib/prisma";
import { getRedisCache, setRedisCache } from "#server/lib/redis";
import { clearTreeSymbols, truncateString } from "#server/utils/source";
import { buildTokens } from "#server/utils/jieba";
import { TREE_MAX_LINE } from "#server/lib/const";
import { getAdapterByType } from "#server/lib/pan/adapters";
import { getClientByAccount } from "#server/lib/pan-instance";
import { getRandomAccountByType } from "#server/lib/account-cache";
import { parseShareUrl } from "#server/lib/pan/share-url";

// 🔒 内存进程锁：阻断高并发的核心大闸
// 确保同一时间，同一个资源文件树，全国只有一个 Worker 在调用网盘 SDK 跑递归，其余并发请求排队共享结果
const treeInflightRequests = new Map<string, Promise<string>>();

/** 目录树缓存 6 小时 */
const TREE_CACHE_TTL = 6 * 60 * 60;

export interface TreeCoreInput {
  /** 明文分享链接（调用方负责解密） */
  url?: string;
  /** 资源 ID，与 url 二选一 */
  id?: string;
}

export interface TreeCoreResult {
  tree: string;
  success: true;
  cache?: "redis" | "inflight" | "db";
}

/**
 * 解析分享链接 / 资源 ID，返回缩进式目录树文本。
 *
 * 三级防御顺序不变：Redis 缓存 → 单飞锁 → 写入前二次检查（双检）。
 * 双检到 set() 之间不存在 await，靠 JS 单线程保证「检查 + 写入」的原子性。
 */
export async function resolveTree(
  input: TreeCoreInput,
): Promise<TreeCoreResult> {
  const { id } = input;
  let url = input.url || "";
  let sourceId = id || "";
  let sourceTitle = "";
  let sourceDescription = "";

  // ⚡ 不管通过 id 还是 url，都映射生成全局唯一的 cacheKey 确保全渠道覆盖
  const cacheKey = id
    ? `tree:id:${id}`
    : `tree:url:${Buffer.from(url).toString("base64").substring(0, 40)}`;

  // 🚀 一级防御：读取分布式高速缓存 Redis
  const cached = await getRedisCache<string>(cacheKey);
  if (cached !== null) {
    return { tree: cached, success: true, cache: "redis" };
  }

  // 🔒 二级防御：互斥单飞锁，阻断多层网盘递归请求对连接池的瞬间榨干
  const inflight = treeInflightRequests.get(cacheKey);
  if (inflight) {
    const activeTree = await inflight;
    return { tree: activeTree, success: true, cache: "inflight" };
  }

  if (id) {
    const source = await prisma.source.findUnique({
      select: {
        id: true,
        url: true,
        title: true,
        description: true,
        menu: true,
        status: true,
      },
      where: { id },
    });
    if (!source || source.status === 0) {
      throw createError({ statusCode: 404, message: "资源不存在或已被删除" });
    }
    url = source.url;
    sourceTitle = source.title || "";
    sourceDescription = source.description || "";
    // 目录文件数太多，直接返回数据库内容，不获取新目录了
    if (source.menu) {
      const lineNum = source.menu.split(/\r?\n/).length;
      if (lineNum >= TREE_MAX_LINE) {
        return {
          cache: "db",
          tree: source.menu,
          success: true,
        };
      }
    }
  }

  // 🔒 三级防御：写入前的二次检查（双检）
  //
  // 上面的检查与本处的 set() 之间隔着 findUnique、菜单行数判断等 await，
  // 每个 await 都会让出事件循环，并发请求因此会「全部通过上面的检查」，
  // 再依次各自上锁 —— 锁形同虚设，同一目录会被并发拉取 N 次。
  const recheck = treeInflightRequests.get(cacheKey);
  if (recheck) {
    const activeTree = await recheck;
    return { tree: activeTree, success: true, cache: "inflight" };
  }

  // 构建核心的文件树递归生成任务链
  const generateTreePromise = (async () => {
    const parsed = parseShareUrl(url);
    const adapter = getAdapterByType(parsed.type);
    if (!adapter) {
      throw createError({ statusCode: 400, message: "不支持的该网盘类型" });
    }

    const account = await requireAccount(parsed.type);
    const client = await getClientByAccount(account);
    const generatedTree = await adapter.buildTree(client, parsed);

    const truncateTree = truncateString(
      generatedTree,
      TREE_MAX_LINE,
      "\n(文件过多，已截断显示)",
    );

    // 写入 Redis 缓存（保存6小时）
    await setRedisCache(cacheKey, truncateTree, TREE_CACHE_TTL);

    // 异步写库：改用非阻塞式后台运行，不再挂起当前的 HTTP 响应时间
    if (sourceId && truncateTree) {
      const tokens = buildTokens(
        sourceTitle,
        sourceDescription,
        clearTreeSymbols(truncateTree),
      );

      prisma.$executeRaw`UPDATE "Source" SET "menu" = ${truncateTree}, "searchVector" = to_tsvector('simple', ${tokens}) WHERE id = ${sourceId}`.catch(
        (err) => console.error("更新菜单树失败:", err),
      );
    }

    return truncateTree;
  })();

  // 登记锁
  treeInflightRequests.set(cacheKey, generateTreePromise);

  try {
    const tree = await generateTreePromise;
    return {
      tree,
      success: true,
    };
  } finally {
    // 🔒 办完手续，释放锁
    treeInflightRequests.delete(cacheKey);
  }
}

async function requireAccount(type: string) {
  const account = await getRandomAccountByType(type);
  if (!account) {
    throw createError({ statusCode: 500, message: "没有可用的网盘账号" });
  }
  return account;
}
