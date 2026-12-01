// 「禁止搜索引擎收录」范围匹配与 robots 规则测试
// 对应源码：shared/noindex.ts

import { describe, expect, it } from "vitest";
import {
  buildRobotsDisallow,
  isPathNoindexed,
  normalizePath,
  parseNoindexScopes,
  resolveNoindexScope,
} from "./noindex";

describe("normalizePath", () => {
  it("去掉 query、hash 与尾斜杠", () => {
    expect(normalizePath("/music/abc/?a=1#top")).toBe("/music/abc");
    expect(normalizePath("/music/")).toBe("/music");
  });

  it("根路径保留 /", () => {
    expect(normalizePath("/")).toBe("/");
    expect(normalizePath("")).toBe("/");
  });
});

describe("resolveNoindexScope", () => {
  it("按前缀识别各页面范围", () => {
    expect(resolveNoindexScope("/")).toBe("home");
    expect(resolveNoindexScope("/music/abc")).toBe("music");
    expect(resolveNoindexScope("/source/xyz")).toBe("source");
    expect(resolveNoindexScope("/categorie/7")).toBe("categorie");
    expect(resolveNoindexScope("/page/app")).toBe("page");
    expect(resolveNoindexScope("/search?keyword=x")).toBe("search");
  });

  it("前缀不跨级误判：/musicx 不算音乐页", () => {
    expect(resolveNoindexScope("/musicx")).toBe("other");
    expect(resolveNoindexScope("/sourcecode/1")).toBe("other");
  });

  it("未单独列出的页面归入兜底范围", () => {
    expect(resolveNoindexScope("/book/1")).toBe("other");
    expect(resolveNoindexScope("/announcement")).toBe("other");
  });
});

describe("parseNoindexScopes", () => {
  it("过滤非法 key、去重并按固定顺序输出", () => {
    expect(parseNoindexScopes("categorie,music,foo,music")).toEqual([
      "music",
      "categorie",
    ]);
  });

  it("空值返回空数组", () => {
    expect(parseNoindexScopes("")).toEqual([]);
    expect(parseNoindexScopes(undefined)).toEqual([]);
  });
});

describe("isPathNoindexed", () => {
  it("只对勾选的范围生效", () => {
    expect(isPathNoindexed("/music/abc", ["music"])).toBe(true);
    expect(isPathNoindexed("/source/abc", ["music"])).toBe(false);
  });

  it("全站开关优先于范围", () => {
    expect(isPathNoindexed("/source/abc", [], true)).toBe(true);
  });
});

describe("buildRobotsDisallow", () => {
  it("全站开关只出一条 /", () => {
    expect(buildRobotsDisallow(["music"], true)).toEqual(["/"]);
  });

  it("勾选首页等价全站禁止", () => {
    expect(buildRobotsDisallow(["home", "music"])).toEqual(["/"]);
  });

  it("多范围逐条输出，且不含后台路径", () => {
    expect(buildRobotsDisallow(["music", "categorie"])).toEqual([
      "/music",
      "/categorie",
    ]);
  });
});
