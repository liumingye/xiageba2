import { streamWebSearch } from "#server/utils/web-search-sse";

export default defineEventHandler(async (event) => {
  const query = getQuery(event);
  const title = query.title as string;

  if (!title?.trim()) {
    throw createError({ statusCode: 400, message: "缺少 title 参数" });
  }

  await streamWebSearch(event, title.replace(/"/g, "").trim());
});
