import { getConfigValues, setConfigValues } from "#server/lib/config-cache";
import { parseNoindexScopes } from "#shared/noindex";

const KEYS = ["site_noindex", "site_noindex_scopes"];

/**
 * 搜索引擎收录开关（后台「系统配置 → 安全配置」）
 *
 * - site_noindex = "1"：全站禁止收录，优先级最高
 * - site_noindex_scopes：按页面范围禁止，逗号分隔的 scope key（见 shared/noindex.ts）
 *
 * 两个消费点（robots.txt、页面 head）都读不缓存的配置内存缓存，
 * 保存后立即生效，无需清 Nitro 缓存。
 */
export default defineEventHandler(async (event) => {
  if (event.method === "GET") {
    const values = await getConfigValues(KEYS);
    return {
      data: {
        site_noindex: values.site_noindex || "",
        site_noindex_scopes: parseNoindexScopes(values.site_noindex_scopes),
      },
    };
  }

  if (event.method !== "POST") {
    throw createError({ statusCode: 405, message: "不支持的请求方法" });
  }

  const body = await readBody(event);
  const configs: { key: string; value: string }[] = [];

  if (body?.site_noindex !== undefined) {
    configs.push({
      key: "site_noindex",
      value:
        body.site_noindex === true || body.site_noindex === "1" ? "1" : "0",
    });
  }

  if (body?.site_noindex_scopes !== undefined) {
    // 数组或逗号串都收，落库前统一按合法 key 过滤去重
    const raw = Array.isArray(body.site_noindex_scopes)
      ? body.site_noindex_scopes.join(",")
      : String(body.site_noindex_scopes);
    configs.push({
      key: "site_noindex_scopes",
      value: parseNoindexScopes(raw).join(","),
    });
  }

  await setConfigValues(configs);
  return { success: true };
});
