import { resolveGeturl } from "#server/lib/pan/geturl-core";
import { parseOpenUrlOrId } from "#server/utils/open-api";

/**
 * POST /api/open/source/geturl
 *
 * 请求体：{ "url": "https://pan.quark.cn/s/xxx?pwd=abcd" } 或 { "id": "资源ID" }
 *
 * 与站内 /api/source/geturl 的差别：
 * - url 传明文分享链接（站内传 AES 密文）
 * - 不做人机验证、不做 IP 每日转存限额：API Token 本身就是准入凭证
 *
 * 转存链路与单飞锁和站内共用（pan/geturl-core），同一条链接并发请求只转存一次。
 */
export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const { url, id } = parseOpenUrlOrId(body ?? {});

  return resolveGeturl(event, { url, id });
});
