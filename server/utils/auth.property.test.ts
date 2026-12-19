/**
 * 后台鉴权的属性测试。
 *
 * 覆盖的历史修复：
 * - 04f92f30「管理员令牌支持吊销」：令牌轮转必须继承原会话的绝对过期点，
 *   不能靠反复刷新把 7 天会话无限延长；剩余有效期必须与 exp 自洽。
 * - 7cbdc204「access + refresh 双 token」：两种令牌密钥不同，互相冒用必须失败。
 * - bef5dc32「时序侧信道」：safeEqual 对任意输入都不抛错，且在良构字符串上
 *   与 === 完全等价（长度不等也必须返回 false，而不是抛异常）。
 * - 68bb9bbc「占位值 ADMIN_SECRET 拒绝签发」：见 admin-secret.test.ts，这里只
 *   锁定签发/校验链路本身的代数性质。
 *
 * 断言的是「任意用户名 / 任意过期时间 / 任意篡改位置」下都成立的规律。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as fc from "fast-check";
import {
  ACCESS_TOKEN_TTL,
  REFRESH_TOKEN_TTL,
  credentialStamp,
  generateAccessToken,
  generateRefreshToken,
  issueTokens,
  rotateTokens,
  rotateVerifiedTokens,
  safeEqual,
  verifyToken,
  verifyTokenDetailed,
  type VerifiedToken,
} from "#server/utils/auth";

const RUNS = { numRuns: 200 };
const SECRET = "property-test-admin-secret-9f2c71d4";

let originalSecret: string | undefined;

beforeAll(() => {
  originalSecret = process.env.ADMIN_SECRET;
  process.env.ADMIN_SECRET = SECRET;
});

afterAll(() => {
  if (originalSecret === undefined) delete process.env.ADMIN_SECRET;
  else process.env.ADMIN_SECRET = originalSecret;
});

const decodePart = (part: string): any =>
  JSON.parse(Buffer.from(part, "base64url").toString());

/** 判断孤立代理项（fast-check 的 fullUnicodeString 会生成） */
const hasLoneSurrogate = (s: string) => {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
};

const wellFormedString = (maxLength = 64) =>
  fc.fullUnicodeString({ maxLength }).filter((s) => !hasLoneSurrogate(s));

const username = fc.string({ minLength: 1, maxLength: 32 });
const cred = { uid: "adm_property_1", pv: "0123456789abcdef" };

describe("签发 / 校验的往返不变量", () => {
  it("任意用户名：access 与 refresh 都能解出原用户名与凭据标识", () => {
    fc.assert(
      fc.property(username, (name) => {
        const access = verifyTokenDetailed(generateAccessToken(name, cred), "access");
        const refresh = verifyTokenDetailed(generateRefreshToken(name, cred), "refresh");

        for (const decoded of [access, refresh]) {
          expect(decoded).not.toBeNull();
          expect(decoded!.username).toBe(name);
          expect(decoded!.uid).toBe(cred.uid);
          expect(decoded!.pv).toBe(cred.pv);
          expect(decoded!.jti).toHaveLength(32);
        }
        // 有效期与常量一致（签发瞬间，允许几秒调度/跨秒误差）
        expect(
          Math.abs(
            access!.exp - (Math.floor(Date.now() / 1000) + ACCESS_TOKEN_TTL),
          ),
        ).toBeLessThanOrEqual(3);
        expect(
          Math.abs(
            refresh!.exp - (Math.floor(Date.now() / 1000) + REFRESH_TOKEN_TTL),
          ),
        ).toBeLessThanOrEqual(3);
      }),
      RUNS,
    );
  });

  it("类型隔离：任意用户名下，access 不能当 refresh，refresh 不能当 access", () => {
    fc.assert(
      fc.property(username, (name) => {
        const access = generateAccessToken(name, cred);
        const refresh = generateRefreshToken(name, cred);

        expect(verifyTokenDetailed(access, "refresh")).toBeNull();
        expect(verifyTokenDetailed(refresh, "access")).toBeNull();
        expect(verifyToken(refresh)).toBeNull();
        // 各自的正确类型都能通过
        expect(verifyToken(access)).toEqual({ username: name });
        expect(verifyToken(refresh, "refresh")).toEqual({ username: name });
      }),
      RUNS,
    );
  });

  it("篡改 header / payload 任意首字符后校验必然失败", () => {
    fc.assert(
      fc.property(username, fc.constantFrom("header", "payload"), (name, which) => {
        const token = generateAccessToken(name, cred);
        const parts = token.split(".");
        const index = which === "header" ? 0 : 1;
        const original = parts[index]!;
        const replacement = original[0] === "A" ? "B" : "A";
        parts[index] = replacement + original.slice(1);

        expect(verifyTokenDetailed(parts.join("."), "access")).toBeNull();
      }),
      RUNS,
    );
  });

  it("任意非三段式字符串一律返回 null，不抛异常", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (garbage) => {
        expect(() => verifyTokenDetailed(garbage, "access")).not.toThrow();
        if (garbage.split(".").length !== 3) {
          expect(verifyTokenDetailed(garbage, "access")).toBeNull();
        }
      }),
      RUNS,
    );
  });
});

describe("refresh 轮转的绝对过期不变量", () => {
  const now = () => Math.floor(Date.now() / 1000);

  it("任意剩余时长：新 refresh 的 exp 原样继承，不延长会话", () => {
    fc.assert(
      fc.property(
        username,
        // 至少 60 秒，避免「同一秒内 now 变化 / 调度延迟」把边界打成已过期
        fc.integer({ min: 60, max: REFRESH_TOKEN_TTL }),
        (name, remaining) => {
          const verified: VerifiedToken = {
            username: name,
            exp: now() + remaining,
            jti: "jti_property",
            uid: cred.uid,
            pv: cred.pv,
          };

          const rotated = rotateVerifiedTokens(verified);
          expect(rotated).not.toBeNull();

          const refreshPayload = decodePart(rotated!.refreshToken.split(".")[1]!);
          // 核心：绝对过期点不变（旧实现会因为每次刷新都签满 7 天而无限续期）
          expect(refreshPayload.exp).toBe(verified.exp);
          expect(refreshPayload.sub).toBe(name);
          expect(refreshPayload.typ).toBe("refresh");
          expect(refreshPayload.uid).toBe(cred.uid);
          expect(refreshPayload.pv).toBe(cred.pv);

          // 剩余有效期与 exp 自洽（允许几秒调度/跨秒误差）
          expect(rotated!.refreshExpiresIn).toBeLessThanOrEqual(remaining);
          expect(rotated!.refreshExpiresIn).toBeGreaterThanOrEqual(remaining - 3);

          // access 始终是完整的一小时
          const accessPayload = decodePart(rotated!.accessToken.split(".")[1]!);
          expect(accessPayload.exp - accessPayload.iat).toBe(ACCESS_TOKEN_TTL);
          expect(accessPayload.exp).not.toBe(verified.exp);
        },
      ),
      RUNS,
    );
  });

  it("任意已过期 / 刚过期时刻：不再续期", () => {
    fc.assert(
      fc.property(
        username,
        fc.integer({ min: 5, max: 10 * 365 * 24 * 3600 }),
        (name, ago) => {
          const verified: VerifiedToken = {
            username: name,
            exp: now() - ago,
            jti: "jti_property",
            uid: cred.uid,
            pv: cred.pv,
          };
          expect(rotateVerifiedTokens(verified)).toBeNull();
        },
      ),
      RUNS,
    );
  });

  it("rotateTokens 对任意字符串都只返回 null 或一对可互验的令牌", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (garbage) => {
        const out = rotateTokens(garbage);
        if (out === null) return;
        expect(verifyToken(out.accessToken, "access")).not.toBeNull();
        expect(verifyToken(out.refreshToken, "refresh")).not.toBeNull();
        expect(out.expiresIn).toBe(ACCESS_TOKEN_TTL);
      }),
      RUNS,
    );
  });
});

describe("issueTokens / 凭据指纹", () => {
  it("任意管理员记录：签出的令牌都能反查到同一 uid 与密码指纹", () => {
    fc.assert(
      fc.property(
        fc.record({
          id: fc.uuid(),
          username,
          password: fc.string({ minLength: 1, maxLength: 24 }),
        }),
        (admin) => {
          const tokens = issueTokens(admin);
          expect(tokens.expiresIn).toBe(ACCESS_TOKEN_TTL);
          expect(tokens.refreshExpiresIn).toBe(REFRESH_TOKEN_TTL);

          const expectedStamp = credentialStamp(admin.password);
          for (const [token, type] of [
            [tokens.accessToken, "access"],
            [tokens.refreshToken, "refresh"],
          ] as const) {
            const decoded = verifyTokenDetailed(token, type)!;
            expect(decoded.username).toBe(admin.username);
            expect(decoded.uid).toBe(admin.id);
            expect(decoded.pv).toBe(expectedStamp);
          }
        },
      ),
      RUNS,
    );
  });

  it("指纹恒为 16 位小写 hex，确定性，且不同密码不碰撞", () => {
    expect(credentialStamp("")).toMatch(/^[0-9a-f]{16}$/);
    fc.assert(
      fc.property(
        wellFormedString(),
        wellFormedString().filter((s) => s.length > 0),
        (a, b) => {
          expect(credentialStamp(a)).toBe(credentialStamp(a));
          expect(credentialStamp(a)).toMatch(/^[0-9a-f]{16}$/);
          if (a !== b) expect(credentialStamp(a)).not.toBe(credentialStamp(b));
        },
      ),
      RUNS,
    );
  });
});

describe("safeEqual 的等价与健壮性", () => {
  it("良构字符串上与 === 完全等价（长度不等返回 false，不抛错）", () => {
    fc.assert(
      fc.property(wellFormedString(64), wellFormedString(64), (a, b) => {
        expect(() => safeEqual(a, b)).not.toThrow();
        expect(safeEqual(a, b)).toBe(a === b);
      }),
      RUNS,
    );
  });

  it("自反：任意字符串（含孤立代理项）与自身比较恒为 true", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 64 }), (s) => {
        expect(safeEqual(s, s)).toBe(true);
      }),
      RUNS,
    );
  });

  it("长度不同恒为 false，超长输入不抛错", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 32 }),
        fc.string({ minLength: 1, maxLength: 32 }),
        (a, b) => {
          if (a.length === b.length) return;
          expect(safeEqual(a, b)).toBe(false);
        },
      ),
      RUNS,
    );
    expect(safeEqual("a".repeat(10_000), "a".repeat(10_001))).toBe(false);
    expect(safeEqual("a".repeat(10_000), "a".repeat(10_000))).toBe(true);
  });
});
