import { decryptUrl } from "#server/lib/crypto";
import { resolveTree } from "#server/lib/pan/tree-core";
import { assertBotDefense } from "#server/utils/bot-defense";

export default defineEventHandler(async (event) => {
  // BOT 防御闸门：未启用时直接放行，启用后需携带有效通行令牌
  await assertBotDefense(event, "/api/source/tree");

  const query = getQuery(event);
  const inputUrl = query.url as string | undefined;
  const id = query.id as string | undefined;

  if (!inputUrl && !id) {
    throw createError({ statusCode: 400, message: "缺少参数 url 或 id" });
  }

  if (id && inputUrl) {
    throw createError({ statusCode: 400, message: "id 和 url 不能同时存在" });
  }

  let url = "";
  if (inputUrl) {
    const decryptedUrl = await decryptUrl(inputUrl);
    if (decryptedUrl === null) {
      throw createError({ statusCode: 400, message: "链接解密失败" });
    }
    url = decryptedUrl;
  }

  // 递归生成链路（Redis 缓存 → 单飞锁 → 网盘 SDK）在 pan/tree-core，与开放 API 共用
  return resolveTree({ url: url || undefined, id });
});
