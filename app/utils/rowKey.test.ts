import { describe, expect, it } from "vitest";
import { reactive, ref } from "vue";
import { rowKey } from "./rowKey";

describe("rowKey", () => {
  it("同一对象多次取 key 结果一致，不同对象互不相同", () => {
    const a = {};
    const b = {};
    expect(rowKey(a)).toBe(rowKey(a));
    expect(rowKey(a)).not.toBe(rowKey(b));
  });

  it("响应式数组中的对象：key 不随位置变化", () => {
    const form = ref({ rows: [{ v: "a" }, { v: "b" }, { v: "c" }] });

    const keyB = rowKey(form.value.rows[1]!);
    const keyC = rowKey(form.value.rows[2]!);

    form.value.rows.splice(1, 1);

    expect(rowKey(form.value.rows[1]!)).toBe(keyC);
    expect(rowKey(form.value.rows[1]!)).not.toBe(keyB);
  });

  it("直接修改对象的属性不会改变 key（Vue 响应式代理对同一目标保持同一引用）", () => {
    const state = reactive({ rows: [{ v: "a" }] });
    const before = rowKey(state.rows[0]!);
    state.rows[0]!.v = "changed";
    expect(rowKey(state.rows[0]!)).toBe(before);
  });
});
