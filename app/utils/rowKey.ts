/**
 * 给没有稳定 id 的列表项生成 v-for 的稳定 key。
 *
 * 按对象身份（引用）分配，所以 splice 删除中间行后，其余行的 key 不随位置变化，
 * 输入框焦点等组件内部状态不会错位。不需要往数据里加字段，提交时也就不会带上多余属性。
 * 只适用于对象项，且对象本身不能被整体替换（替换即视为新行）。
 */
const assignedKeys = new WeakMap<object, number>();
let nextKey = 0;

export const rowKey = (item: object): number => {
  let key = assignedKeys.get(item);
  if (key === undefined) {
    key = ++nextKey;
    assignedKeys.set(item, key);
  }
  return key;
};
