import { getConfigValues } from "#server/lib/config-cache";
import { buildRobotsDisallow, parseNoindexScopes } from "#shared/noindex";

/**
 * robots.txt
 *
 * 后台「安全配置 → 禁止搜索引擎收录」：
 * - 全站开关（site_noindex=1）只返回一条 Disallow: /，并去掉 Sitemap 声明；
 * - 按页面范围禁止时，逐个列出对应路径，其余页面照常收录。
 */
export default defineEventHandler(async (event) => {
  setResponseHeader(event, "content-type", "text/plain");
  const { protocol, host } = getRequestURL(event);

  const values = await getConfigValues(["site_noindex", "site_noindex_scopes"]);
  const all = values.site_noindex === "1";
  const disallow = buildRobotsDisallow(
    parseNoindexScopes(values.site_noindex_scopes),
    all,
  );

  if (all) {
    // 已开启「禁止搜索引擎收录」（全站）
    return `User-agent: *
Disallow: /
`;
  }

  const disallowRules = disallow.map((p) => `Disallow: ${p}`).join("\n");

  return `User-agent: *
Content-Signal: search=yes,ai-train=no,use=reference
Allow: /
${disallowRules ? `${disallowRules}\n` : ""}Disallow: /admin/

User-agent: Amazonbot
Disallow: /

User-agent: Applebot-Extended
Disallow: /

User-agent: Bytespider
Disallow: /

User-agent: CCBot
Disallow: /

User-agent: ClaudeBot
Disallow: /

User-agent: CloudflareBrowserRenderingCrawler
Disallow: /

User-agent: Google-Extended
Disallow: /

User-agent: GPTBot
Disallow: /

User-agent: meta-externalagent
Disallow: /

User-agent: PerplexityBot
Disallow: /

User-agent: YouBot
Disallow: /

User-agent: OAI-SearchBot
Disallow: /

Sitemap: ${protocol}//${host}/sitemap.xml`;
});
