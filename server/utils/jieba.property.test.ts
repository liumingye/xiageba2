/**
 * tsquery 构造的属性测试（检索核心）。
 *
 * 覆盖的历史修复：
 * - 533b21b2「修复可能的 SQL 注入」：搜索词必须只能以带引号的 lexeme 进入
 *   to_tsquery，任何引号 / 反斜杠 / 运算符 / 分隔符都不能穿透到查询串。
 * - e2 相关回归「websearch_to_tsquery 静默丢括号」：放宽层必须显式带括号，
 *   否则 `A & (B | C)` 会退化成 `(A & B) | C`。
 * - 000e465a「修复分词不一致」：索引端与查询端共用 sanitizeToken，查询计划里
 *   的每个词元都必须能安全进入 tsquery。
 *
 * 断言的是「任意 Unicode 输入下都成立的结构不变量」，不是某个具体查询串：
 * 1. 每个 tier / rankQuery / looseQuery 语法良构（引号成对、括号平衡、无空词元）
 * 2. 所有引号词元都匹配 ^[\p{L}\p{N}]+$
 * 3. groups 内 token 不重复（大小写不敏感）、weight = 码点长度 × 出现次数
 * 4. 精准模式只产出最严格的一层，且与非精准模式的 exact 层完全一致
 * 5. 非精准模式在有 >=2 个词时一定产出带括号的 relaxed 层
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import {
  analyzeQuery,
  buildTsQuery,
  cutForSearch,
  isFillerToken,
} from "#server/utils/jieba";

const RUNS = { numRuns: 250 };

/** 与实现里 SAFE_LEXEME 等价的判定：只允许字母与数字（含 CJK） */
const SAFE_LEXEME = /^[\p{L}\p{N}]+$/u;

/**
 * 校验一条 to_tsquery 串的结构良构性。
 *
 * 不做完整语法解析，只锁定「不可能被注入 / 不会被 PG 拒绝」的硬条件：
 * - 引号成对，且引号内只有字母数字
 * - 去掉引号词元后只剩空格、括号和 & |
 * - 括号平衡、无空括号、无连续运算符、首尾不是运算符
 */
function assertWellFormedTsQuery(query: string): void {
  // 空计划（没有可用词）允许是全空串
  if (query === "") return;

  const lexemes = Array.from(query.matchAll(/"([^"]*)"/g), (m) => m[1] ?? "");
  expect(lexemes.length).toBeGreaterThan(0);
  for (const lexeme of lexemes) {
    expect(lexeme, `词元 ${JSON.stringify(lexeme)} 含有非字母数字字符`).toMatch(
      SAFE_LEXEME,
    );
  }

  // 引号必须成对：去掉词元后不应残留任何引号
  const skeleton = query.replace(/"[^"]*"/g, "T");
  expect(skeleton).toMatch(/^[T()&| ]+$/);
  expect(skeleton).not.toContain('"');
  // 注入字符不该出现在骨架里（引号内已被 SAFE_LEXEME 限死）
  expect(skeleton).not.toMatch(/['\\:;,<>/*]/);

  let depth = 0;
  for (const ch of skeleton) {
    if (ch === "(") depth++;
    if (ch === ")") {
      depth--;
      expect(depth, `括号提前闭合：${query}`).toBeGreaterThanOrEqual(0);
    }
  }
  expect(depth, `括号未闭合：${query}`).toBe(0);

  expect(skeleton).not.toMatch(/\(\s*\)/); // 空括号
  expect(skeleton).not.toMatch(/[&|]\s*[&|]/); // 连续运算符
  expect(skeleton).not.toMatch(/^[&|]/);
  expect(skeleton).not.toMatch(/[&|]\s*$/);
  expect(skeleton).not.toMatch(/TT/); // 两个词元直接相邻
}

/** 任意 Unicode 查询词（含 emoji、全角符号、tsquery 元字符、控制字符） */
const rawQuery = fc.fullUnicodeString({ maxLength: 24 });

describe("analyzeQuery 的 tsquery 良构性", () => {
  it("任意输入：所有 tier 与 rankQuery / looseQuery 都语法良构", () => {
    fc.assert(
      fc.property(rawQuery, (input) => {
        const plan = analyzeQuery(input);

        for (const tier of plan.tiers) {
          expect(tier.name, "tier 必须有名字").toBeTruthy();
          assertWellFormedTsQuery(tier.query);
        }
        assertWellFormedTsQuery(plan.rankQuery);
        assertWellFormedTsQuery(plan.looseQuery);

        // rankQuery 必须是最宽的精确层（与实现注释一致）
        expect(plan.rankQuery).toBe(plan.tiers.at(-1)?.query ?? "");
      }),
      RUNS,
    );
  });

  it("注入字符不会穿透到查询串：引号外只剩 & | ( ) 与空格", () => {
    fc.assert(
      fc.property(
        fc.stringOf(
          fc.constantFrom(
            "'",
            '"',
            "\\",
            ":",
            "*",
            "&",
            "|",
            "!",
            "(",
            ")",
            ";",
            "--",
            " ",
            "周",
            "杰",
            "伦",
          ),
          { maxLength: 20 },
        ),
        (input) => {
          const plan = analyzeQuery(input);
          for (const tier of plan.tiers) {
            assertWellFormedTsQuery(tier.query);
            // 词元只可能是汉字，运算符只能是 & | ( )
            expect(tier.query.replace(/"[^"]*"/g, "")).toMatch(/^[()&| ]*$/);
          }
        },
      ),
      RUNS,
    );
  });

  it("groups 的词元全部是安全 lexeme，且大小写不敏感地不重复", () => {
    fc.assert(
      fc.property(rawQuery, (input) => {
        const plan = analyzeQuery(input);
        const seen = new Set<string>();

        for (const group of plan.groups) {
          expect(group.token).toMatch(SAFE_LEXEME);
          for (const member of group.members) {
            expect(member).toMatch(SAFE_LEXEME);
          }
          const lowered = group.token.toLocaleLowerCase();
          expect(seen.has(lowered), `重复词元：${group.token}`).toBe(false);
          seen.add(lowered);
        }
      }),
      RUNS,
    );
  });

  it("weight / count / filler 与词元本身自洽", () => {
    fc.assert(
      fc.property(rawQuery, (input) => {
        const plan = analyzeQuery(input);
        for (const group of plan.groups) {
          expect(group.count).toBeGreaterThanOrEqual(1);
          expect(group.weight).toBe(Array.from(group.token).length * group.count);
          expect(group.filler).toBe(isFillerToken(group.token));
        }
      }),
      RUNS,
    );
  });

  it("排序稳定：冗余词靠后，其次按 weight 降序、码点长度降序", () => {
    fc.assert(
      fc.property(rawQuery, (input) => {
        const groups = analyzeQuery(input).groups;
        for (let i = 1; i < groups.length; i++) {
          const a = groups[i - 1]!;
          const b = groups[i]!;
          if (a.filler !== b.filler) {
            expect(a.filler).toBe(false);
            expect(b.filler).toBe(true);
            continue;
          }
          if (a.weight !== b.weight) {
            expect(a.weight).toBeGreaterThanOrEqual(b.weight);
          }
        }
      }),
      RUNS,
    );
  });

  it("精准模式下非精准模式的第一层完全一致（同一套 exact 语义）", () => {
    fc.assert(
      fc.property(rawQuery, (input) => {
        const exact = analyzeQuery(input, true);
        const fuzzy = analyzeQuery(input, false);

        expect(exact.tiers.length).toBeLessThanOrEqual(1);
        expect(exact.tiers[0]?.name ?? "exact").toBe("exact");
        expect(exact.tiers[0]?.query ?? "").toBe(fuzzy.tiers[0]?.query ?? "");
      }),
      RUNS,
    );
  });

  it("宽松层括号不丢：>=2 个词的非精准查询一定有 relaxed 层且带括号", () => {
    fc.assert(
      fc.property(rawQuery, (input) => {
        const plan = analyzeQuery(input, false);
        if (plan.groups.length < 2) return;

        const relaxed = plan.tiers.find((t) => t.name === "relaxed");
        expect(relaxed, `输入 ${JSON.stringify(input)} 缺 relaxed 层`).toBeTruthy();
        expect(relaxed!.query).toContain("(");
        expect(relaxed!.query).toContain(")");
      }),
      RUNS,
    );
  });

  it("looseQuery 是全 OR：不含 &，且每个 group 的词元都出现", () => {
    fc.assert(
      fc.property(rawQuery, (input) => {
        const plan = analyzeQuery(input);
        if (plan.groups.length === 0) {
          expect(plan.looseQuery).toBe("");
          return;
        }
        expect(plan.looseQuery).not.toContain("&");
        // 单个词族时退化成单个词元，没有 OR；多词族必须是 OR
        if (plan.groups.length > 1) expect(plan.looseQuery).toContain("|");
        for (const group of plan.groups) {
          for (const member of group.members) {
            expect(plan.looseQuery).toContain(`"${member}"`);
          }
        }
      }),
      RUNS,
    );
  });

  it("同一输入的分析结果可重复（纯函数，无隐藏状态）", () => {
    fc.assert(
      fc.property(rawQuery, (input) => {
        expect(analyzeQuery(input)).toEqual(analyzeQuery(input));
      }),
      RUNS,
    );
  });
});

describe("buildTsQuery 的良构性（索引/查询共用 sanitizeToken）", () => {
  it("任意 token 数组：输出良构，且全空 / 全空白输入产出空查询", () => {
    fc.assert(
      fc.property(
        fc.array(fc.fullUnicodeString({ maxLength: 8 }), { maxLength: 8 }),
        fc.boolean(),
        (tokens, exact) => {
          const query = buildTsQuery(tokens, exact);
          assertWellFormedTsQuery(query);

          if (tokens.every((t) => t.trim().length === 0)) {
            expect(query).toBe("");
          }
        },
      ),
      RUNS,
    );
  });

  it("cutForSearch 的词元可以被 buildTsQuery 全部安全使用", () => {
    fc.assert(
      fc.property(rawQuery, (input) => {
        const tokens = cutForSearch(input);
        assertWellFormedTsQuery(buildTsQuery(tokens, false));
        assertWellFormedTsQuery(buildTsQuery(tokens, true));
      }),
      RUNS,
    );
  });
});

describe("历史反例（回归锚点）", () => {
  it("websearch_to_tsquery 会丢掉的括号，这里必须真实存在", () => {
    const plan = analyzeQuery("第四季 开始 推理", false);
    const relaxed = plan.tiers.find((t) => t.name === "relaxed")!;
    // 修复前：交给 websearch_to_tsquery 后变成 '第四季' & '开始' | '推理'
    expect(relaxed.query).toContain("(");
    expect(relaxed.query).toContain(")");
    expect(relaxed.query).toMatch(/^.+ & \(.+\)$/);
    // 括号内是 OR：多个候选词并列，而不是 AND
    expect(relaxed.query).toContain(" | ");
  });

  it("带 SQL / tsquery 注入载荷的搜索词不会产生可执行片段", () => {
    const plan = analyzeQuery(`周杰伦'); DROP TABLE "Source"; --`, false);
    for (const tier of plan.tiers) {
      assertWellFormedTsQuery(tier.query);
      expect(tier.query).not.toContain("'");
      expect(tier.query).not.toContain(";");
      expect(tier.query).not.toContain("--");
      // 引号外只允许运算符与括号；DROP / TABLE 只能作为被引号包住的普通词元
      expect(tier.query.replace(/"[^"]*"/g, "")).toMatch(/^[()&| ]*$/);
    }
  });

  it("别名扩展是 OR 词族，不是 AND（否则永远召回不到）", () => {
    const plan = analyzeQuery("周董", false);
    expect(plan.tiers[0]?.query).toBe('("周董" | "周杰伦")');
  });
});
