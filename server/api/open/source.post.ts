import { createSources } from "#server/lib/source-service";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  return createSources(body);
});
