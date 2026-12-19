import { resolveTree } from "#server/lib/pan/tree-core";
import { parseOpenUrlOrId } from "#server/utils/open-api";

/**
 * GET /api/open/source/tree?url=明文分享链接 | ?id=资源ID
 *
 * 与站内 /api/source/tree 的差别：
 * - url 传明文分享链接（站内传 AES 密文）
 * - 不做人机验证：API Token 本身就是准入凭证
 *
 * 递归生成与单飞锁和站内共用（pan/tree-core），同一目录并发请求只拉取一次。
 */
export default defineEventHandler(async (event) => {
  const { url, id } = parseOpenUrlOrId(getQuery(event));

  return resolveTree({ url, id });
});
