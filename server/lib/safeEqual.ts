import { timingSafeEqual } from "crypto";

/**
 * 恒定时间字符串比较。
 * crypto.timingSafeEqual 要求两个 Buffer 长度完全一致，否则抛错；
 * 长度不等时也做一次比较再返回 false，避免通过耗时推测出长度。
 */
export const safeEqual = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");

  if (bufA.length !== bufB.length) {
    timingSafeEqual(bufA, bufA);
    return false;
  }

  return timingSafeEqual(bufA, bufB);
};
