import { decryptUrl } from "#server/lib/crypto";
import {
  GETURL_DAILY_LIMIT,
  getClientIp,
  getTodayGeturlCount,
  incrementTodayGeturlCount,
} from "#server/lib/geturl-record";
import { resolveGeturl } from "#server/lib/pan/geturl-core";
import { assertBotDefense } from "#server/utils/bot-defense";

export default defineEventHandler(async (event) => {
  if (event.method !== "POST") {
    throw createError({ statusCode: 403, message: "请求方法错误" });
  }

  // BOT 防御闸门：未启用时直接放行，启用后需携带有效通行令牌
  await assertBotDefense(event, "/api/source/geturl");

  const body = await readBody(event);
  const inputUrl = body.url as string | undefined;
  const id = body.id as string | undefined;

  if (!inputUrl && !id) {
    throw createError({ statusCode: 400, message: "缺少参数 url 或 id" });
  }

  if (inputUrl && id) {
    throw createError({ statusCode: 400, message: "同时传入 url 和 id 无效" });
  }

  let sourceUrl = "";
  if (inputUrl) {
    const decryptedUrl = await decryptUrl(inputUrl);
    if (!decryptedUrl)
      throw createError({ statusCode: 400, message: "链接解密失败" });
    sourceUrl = decryptedUrl;
  }

  const clientIp = getClientIp(event);

  // 转存链路（Redis 缓存 → 单飞锁 → 网盘转存）在 pan/geturl-core，与开放 API 共用
  return resolveGeturl(event, {
    url: sourceUrl || undefined,
    id,
    // 🛡️ IP 今日 geturl 记录限流：超过上限不再转存，直接返回原始链接
    beforeTransfer: async (type) =>
      (await getTodayGeturlCount(clientIp, type)) < GETURL_DAILY_LIMIT,
    // 记录 IP 今日 geturl 次数（异步，不阻塞响应）
    afterTransfer: (type) => {
      event.waitUntil(incrementTodayGeturlCount(clientIp, type));
    },
  });
});
