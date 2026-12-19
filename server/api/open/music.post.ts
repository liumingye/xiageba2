import { createMusic } from "#server/lib/music-service";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  return createMusic(body);
});
