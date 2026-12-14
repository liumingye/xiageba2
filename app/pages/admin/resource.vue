<script setup lang="ts">
import { getApiErrorMessage } from "~/utils/apiError";
import { ref, computed, onMounted, watch } from "vue";
import { useRouter, useRoute } from "vue-router";
import { get, post, put, del } from "~/utils/request";
import { purifyUrl } from "~/utils/purifyUrl";
import { rowKey } from "~/utils/rowKey";
import { Loader2 } from "@lucide/vue";
import type { ContextMenuItem, TableColumn, TableRow } from "@nuxt/ui";
import AdminPagination from "~/components/admin/AdminPagination.vue";
import ImportSourceModal from "~/components/admin/ImportSourceModal.vue";
import BatchCategoryModal from "~/components/admin/BatchCategoryModal.vue";
import {
  FILTER_ALL,
  NO_CATEGORY,
  cidParam,
  toApiCid,
} from "~/utils/sourceCategory";

useSeoMeta({
  title: "资源管理",
});

interface Source {
  id: string;
  cid?: number;
  title: string;
  url: string;
  description: string;
  menu: string;
  status: number;
  isSelf: boolean;
  createdAt: string;
}

interface Category {
  id: number;
  name: string;
}

// 分类下拉的哨兵值与归一化逻辑统一放在 utils/sourceCategory
// （导入弹窗、批量分类弹窗也要用，不能只留在这个页面里）

const columns: TableColumn<Source>[] = [
  {
    id: "select",
    enableHiding: false,
    meta: {
      class: { th: "w-10", td: "w-10" },
    },
  },
  { id: "id", accessorKey: "id", header: "ID" },
  { id: "title", accessorKey: "title", header: "资源名称" },
  {
    id: "category",
    accessorKey: "cid",
    header: "分类",
    meta: { class: { th: "min-w-15" } },
  },
  { id: "url", accessorKey: "url", header: "地址" },
  { id: "createdAt", accessorKey: "createdAt", header: "入库时间" },
  {
    id: "status",
    accessorKey: "status",
    header: "状态",
    meta: {
      class: { th: "text-center", td: "text-center" },
    },
  },
  {
    id: "actions",
    meta: {
      class: { th: "text-center", td: "text-center" },
    },
  },
];

const router = useRouter();
const route = useRoute();

const toast = useToast();
const table = useTemplateRef("table");
const columnVisibility = ref({
  id: false,
});

const sources = ref<Source[]>([]);
const categories = ref<Category[]>([]);
// 分类 id → 名称映射：表格每一行都按 cid 取名称，
// 用 Map 式查找替代每行 categories.find 线性扫描
const categoryNameMap = computed<Record<number, string>>(() =>
  Object.fromEntries(categories.value.map((cat) => [cat.id, cat.name])),
);
// 资源的 cid 可能为空（未分类），这里统一兜底成 "-"，避免用 undefined 做索引
const categoryLabel = (cid?: number): string =>
  (cid === undefined ? undefined : categoryNameMap.value[cid]) || "-";
const currentPage = ref(1);
const totalPages = ref(1);
const total = ref(0);
const filterCid = ref<string>(FILTER_ALL);
const keyword = ref("");
const isLoading = ref(false);

// ============ 批量操作 ============
const rowSelection = ref<Record<string, boolean>>({});
const selectedIds = computed(() =>
  Object.keys(rowSelection.value).filter((key) => rowSelection.value[key]),
);
const batchOperating = ref(false);
const showBatchCategoryModal = ref(false);

const clearSelection = () => {
  rowSelection.value = {};
};

const showAddModal = ref(false);
const showEditModal = ref(false);
const newCid = ref<string>(NO_CATEGORY);
const newTitle = ref("");
// 添加弹窗：多个资源地址输入框，默认 3 个。包一层对象是为了让 v-for 能按身份取稳定 key
const newUrls = ref<{ value: string }[]>([{ value: "" }, { value: "" }, { value: "" }]);
const addUrlInput = () => {
  newUrls.value.push({ value: "" });
};
const removeUrlInput = (index: number) => {
  if (newUrls.value.length <= 1) return;
  newUrls.value.splice(index, 1);
};
const newDescription = ref("");
const newMenu = ref("");
const newIsSelf = ref(false);
const editId = ref("");
const editCid = ref<string>("");
const editTitle = ref("");
const editUrl = ref("");
const editDescription = ref("");
const editMenu = ref("");
const editIsSelf = ref(false);
const menuLoading = ref(false);
const menuAbortController = ref<AbortController | null>(null);
const error = ref("");

const showImportModal = ref(false);

const loadSources = async () => {
  let url = `/api/admin/source?page=${currentPage.value}&pageSize=20`;
  const cid = cidParam(filterCid.value);
  if (cid) {
    url += `&cid=${cid}`;
  }
  if (keyword.value) {
    url += `&keyword=${encodeURIComponent(keyword.value)}`;
  }

  isLoading.value = true;
  try {
    const data = await get(url);
    sources.value = data.data;
    categories.value = data.categories;
    totalPages.value = data.totalPages;
    total.value = data.total;
  } catch {
    // ignore
  } finally {
    isLoading.value = false;
    // 数据刷新后清除选择状态，避免残留已不存在的行
    clearSelection();
  }
};

onMounted(async () => {
  // 从 URL 读取分页/筛选参数
  const page = parseInt(route.query.page as string);
  if (page && page > 0) {
    currentPage.value = page;
  }
  const cid = (route.query.cid as string) || FILTER_ALL;
  if (cid) {
    filterCid.value = cid;
  }
  const q = route.query.q as string;
  if (q) {
    keyword.value = q;
  }

  await loadSources();
});

// 监听浏览器前进/后退
watch(
  () => route.query,
  (query) => {
    const page = parseInt(query.page as string) || 1;
    const cid = (query.cid as string) || FILTER_ALL;
    const q = (query.q as string) || "";
    currentPage.value = page;
    filterCid.value = cid;
    keyword.value = q;
    loadSources();
  },
);

/**
 * 把 query 归一成可比较的键（空值视为不存在、键排序）。
 * 用于判断 router.push 是否真的会改变路由——query 不变时 route.query 的 watcher 不会触发。
 */
const queryKey = (query: Record<string, unknown>) =>
  Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(",") : String(v)}`)
    .join("&");

/**
 * 列表只由 route.query 的 watcher 驱动加载（避免与显式调用重复发请求）。
 * query 与当前一致时路由不会变化，此时直接加载一次，保留「点搜索/点当前页可刷新」的行为。
 */
const replaceQueryThenLoad = (query: Record<string, string>) => {
  if (queryKey(query) === queryKey(route.query)) {
    loadSources();
    return;
  }
  router.push({ query });
};

const goToPage = (page: number) => {
  if (page < 1 || page > totalPages.value) return;
  currentPage.value = page;
  replaceQueryThenLoad({ ...route.query, page: page.toString() });
};

/** 搜索/筛选变更：重置页码并同步 URL 查询参数后加载列表 */
const handleFilterChange = () => {
  currentPage.value = 1;
  const query: Record<string, string> = { page: "1" };
  const cid = cidParam(filterCid.value);
  if (cid) {
    query.cid = cid;
  }
  if (keyword.value.trim()) {
    query.q = keyword.value.trim();
  }
  replaceQueryThenLoad(query);
};

const openAddModal = () => {
  showAddModal.value = true;
  newTitle.value = "";
  newUrls.value = [{ value: "" }, { value: "" }, { value: "" }];
  newDescription.value = "";
  newMenu.value = "";
  newIsSelf.value = false;
  error.value = "";
};

const closeAddModal = () => {
  showAddModal.value = false;
};

const openEditModal = (item: Source) => {
  showEditModal.value = true;
  editId.value = item.id;
  editCid.value = item.cid ? String(item.cid) : NO_CATEGORY;
  editTitle.value = item.title;
  editUrl.value = item.url;
  editDescription.value = item.description;
  editMenu.value = item.menu;
  editIsSelf.value = item.isSelf || false;
  error.value = "";
};

const closeEditModal = () => {
  showEditModal.value = false;
  if (menuAbortController.value) {
    menuAbortController.value.abort();
    menuAbortController.value = null;
  }
  menuLoading.value = false;
};

const fetchMenu = async () => {
  if (!editId.value) return;
  if (menuAbortController.value) {
    menuAbortController.value.abort();
  }
  const controller = new AbortController();
  menuAbortController.value = controller;
  menuLoading.value = true;
  try {
    const data = await get(`/api/source/tree?id=${editId.value}`, {
      signal: controller.signal,
    });
    if (data.success) {
      editMenu.value = data.tree || "";
    } else {
      error.value = data.message || "获取目录失败";
    }
  } catch {
    error.value = "获取目录失败";
  } finally {
    menuAbortController.value = null;
    menuLoading.value = false;
  }
};

const isAddingSource = ref(false);
// 地址重复时的选择弹窗
const showDuplicateModal = ref(false);
const duplicateList = ref<{ id: string; title: string; url: string }[]>([]);
const duplicateSubmitting = ref(false);

const addSource = async () => {
  if (isAddingSource.value) return;
  if (!newTitle.value.trim()) {
    error.value = "资源名称不能为空";
    return;
  }
  const urls = parseNewUrls();
  if (!urls.length) {
    error.value = "资源地址不能为空";
    return;
  }

  isAddingSource.value = true;

  try {
    const data = await post("/api/admin/source", {
      cid: toApiCid(newCid.value),
      title: newTitle.value,
      urls,
      description: newDescription.value,
      menu: newMenu.value,
      isSelf: newIsSelf.value,
    });
    if (urls.length > 1) {
      // 多地址批量添加：后端逐条处理并返回统计
      toast.add({
        title: `添加完成：成功 ${data.inserted} 条，更新 ${data.updated} 条，重复 ${data.duplicate} 条，失败 ${data.failed} 条`,
        icon: "i-lucide-check",
        color: "success",
      });
    }
    closeAddModal();
    await loadSources();
  } catch (e: any) {
    const status = e?.response?.status;
    if (status === 409) {
      // 地址重复，弹出选择窗口：更新 / 强制添加 / 跳过重复 / 取消
      duplicateList.value = e?.response?.data?.data?.duplicates || [];
      showDuplicateModal.value = true;
      error.value = "";
    } else {
      error.value = getApiErrorMessage(e, "添加失败");
    }
  } finally {
    isAddingSource.value = false;
  }
};

/** 地址重复后按用户选择重新提交 */
const resolveDuplicate = async (opts: {
  force?: boolean;
  updateExisting?: boolean;
  skipDuplicates?: boolean;
}) => {
  if (duplicateSubmitting.value) return;
  duplicateSubmitting.value = true;

  const urls = parseNewUrls();

  try {
    const data = await post("/api/admin/source", {
      cid: toApiCid(newCid.value),
      title: newTitle.value,
      urls,
      description: newDescription.value,
      menu: newMenu.value,
      isSelf: newIsSelf.value,
      ...opts,
    });
    if (data.success) {
      closeDuplicateModal();
      closeAddModal();
      if (urls.length > 1) {
        // 多地址批量处理：显示统计
        toast.add({
          title: `处理完成：成功 ${data.inserted} 条，更新 ${data.updated} 条，重复 ${data.duplicate} 条，失败 ${data.failed} 条`,
          icon: "i-lucide-check",
          color: "success",
        });
      } else if (opts.skipDuplicates) {
        toast.add({
          title: "已跳过重复地址，未添加新资源",
          icon: "i-lucide-check",
          color: "success",
        });
      } else {
        toast.add({
          title: data.updated ? "已更新资源信息" : "资源添加成功",
          icon: "i-lucide-check",
          color: "success",
        });
      }
      await loadSources();
    }
  } catch (e: any) {
    closeDuplicateModal();
    error.value = getApiErrorMessage(e, "操作失败");
  } finally {
    duplicateSubmitting.value = false;
  }
};

const closeDuplicateModal = () => {
  showDuplicateModal.value = false;
  duplicateList.value = [];
};

const isSaving = ref(false);
const saveEdit = async () => {
  if (isSaving.value) return;
  if (!editId.value) return;
  if (!editTitle.value.trim()) {
    error.value = "资源名称不能为空";
    return;
  }
  if (!editUrl.value.trim()) {
    error.value = "资源地址不能为空";
    return;
  }

  isSaving.value = true;
  try {
    await put(`/api/admin/source/${editId.value}`, {
      cid: toApiCid(editCid.value),
      title: editTitle.value,
      url: editUrl.value,
      description: editDescription.value,
      menu: editMenu.value,
      isSelf: editIsSelf.value,
    });
    closeEditModal();
    await loadSources();
  } catch (e: any) {
    error.value = getApiErrorMessage(e, "保存失败");
  } finally {
    isSaving.value = false;
  }
};

const toggleStatus = async (item: Source) => {
  const newStatus = item.status === 1 ? 0 : 1;

  try {
    await put(`/api/admin/source/${item.id}`, {
      status: newStatus,
    });
    await loadSources();
  } catch (e) {
    toast.add({
      title: getApiErrorMessage(e, "状态更新失败"),
      icon: "i-lucide-x",
      color: "error",
    });
  }
};

const deleteSource = async (id: string) => {
  if (!confirm("确定要删除该资源吗？")) return;

  try {
    await del(`/api/admin/source/${id}`);
    await loadSources();
  } catch (e) {
    toast.add({
      title: getApiErrorMessage(e, "删除失败"),
      icon: "i-lucide-x",
      color: "error",
    });
  }
};

// ============ 批量操作 ============
const batchUpdateStatus = async (status: number) => {
  const ids = selectedIds.value;
  if (!ids.length || batchOperating.value) return;

  batchOperating.value = true;
  try {
    const data = await post("/api/admin/source/batch", {
      action: "status",
      ids,
      status,
    });
    toast.add({
      title:
        status === 1
          ? `已启用 ${data.count} 项资源`
          : `已禁用 ${data.count} 项资源`,
      icon: "i-lucide-check",
      color: "success",
    });
    await loadSources();
  } catch (e: any) {
    toast.add({
      title: getApiErrorMessage(e, "批量操作失败"),
      color: "error",
    });
  } finally {
    batchOperating.value = false;
  }
};

const openBatchCategoryModal = () => {
  if (!selectedIds.value.length) return;
  showBatchCategoryModal.value = true;
};

/** 分类由弹窗组件给出（可能是 NO_CATEGORY 哨兵），这里归一化成接口参数 */
const batchSetCategory = async (cid: string) => {
  const ids = selectedIds.value;
  if (!ids.length || batchOperating.value) return;

  batchOperating.value = true;
  try {
    const data = await post("/api/admin/source/batch", {
      action: "category",
      ids,
      cid: toApiCid(cid),
    });
    toast.add({
      title: `已更新 ${data.count} 项资源的分类`,
      icon: "i-lucide-check",
      color: "success",
    });
    showBatchCategoryModal.value = false;
    await loadSources();
  } catch (e: any) {
    toast.add({
      title: getApiErrorMessage(e, "批量设置分类失败"),
      color: "error",
    });
  } finally {
    batchOperating.value = false;
  }
};

const batchDelete = async () => {
  const ids = selectedIds.value;
  if (!ids.length || batchOperating.value) return;
  if (!confirm(`确定要删除选中的 ${ids.length} 项资源吗？删除后不可恢复。`)) {
    return;
  }

  batchOperating.value = true;
  try {
    const data = await post("/api/admin/source/batch", {
      action: "delete",
      ids,
    });
    toast.add({
      title: `已删除 ${data.count} 项资源`,
      icon: "i-lucide-check",
      color: "success",
    });
    await loadSources();
  } catch (e: any) {
    toast.add({
      title: getApiErrorMessage(e, "批量删除失败"),
      color: "error",
    });
  } finally {
    batchOperating.value = false;
  }
};

/** 解析添加弹窗中多个输入框的地址，返回去重后的地址数组 */
function parseNewUrls(): string[] {
  return [...new Set(newUrls.value.map((item) => item.value.trim()).filter(Boolean))];
}

/** 粘贴剪贴板内容到添加弹窗指定输入框并自动净化 */
async function pasteAndPurifyAt(index: number) {
  try {
    const raw = await navigator.clipboard.readText();
    if (!raw) return;
    newUrls.value[index]!.value = purifyUrl(raw);
  } catch {
    toast.add({ title: "无法读取剪贴板", color: "error" });
  }
}

/** 净化添加弹窗指定输入框中的链接 */
function purifyCurrentAt(index: number) {
  if (!newUrls.value[index]!.value) return;
  newUrls.value[index]!.value = purifyUrl(newUrls.value[index]!.value);
}

/** 粘贴剪贴板内容到编辑弹窗并自动净化 */
async function pasteAndPurifyEdit() {
  try {
    const raw = await navigator.clipboard.readText();
    if (!raw) return;
    editUrl.value = purifyUrl(raw);
  } catch {
    toast.add({ title: "无法读取剪贴板", color: "error" });
  }
}

/** 净化编辑弹窗输入框中的链接 */
function purifyCurrentEdit() {
  editUrl.value = purifyUrl(editUrl.value);
}

const items = ref<ContextMenuItem[]>([]);
// 右键时页面上已选中的文本，供「复制文本」菜单项使用
const selectedText = ref("");

const copySelectedText = async () => {
  if (!selectedText.value) return;
  try {
    await navigator.clipboard.writeText(selectedText.value);
    toast.add({
      title: "已复制选中文本",
      icon: "i-lucide-check",
      color: "success",
    });
  } catch {
    toast.add({
      title: "复制失败，请手动选择复制",
      icon: "i-lucide-x",
      color: "error",
    });
  }
};

/** Ctrl + 右键：拦截事件不让自定义菜单打开，保留浏览器原生菜单 */
function onContextCapture(e: MouseEvent) {
  if (e.ctrlKey) {
    e.stopPropagation();
  }
}

function getRowItems(row: TableRow<Source>): ContextMenuItem[] {
  // 有选中文本时才显示「复制文本」
  const copyTextItems: ContextMenuItem[] = selectedText.value
    ? [
        [
          {
            label: "复制文本",
            icon: "i-lucide-copy",
            onSelect() {
              copySelectedText();
            },
          },
        ],
      ]
    : [];

  // 有选中项时追加批量操作菜单组
  const batchItems: ContextMenuItem[] = selectedIds.value.length
    ? [
        [
          {
            type: "label",
            label: `批量操作（已选 ${selectedIds.value.length} 项）`,
          },
          {
            label: "批量启用",
            icon: "i-lucide-circle-check",
            onSelect() {
              batchUpdateStatus(1);
            },
          },
          {
            label: "批量禁用",
            icon: "i-lucide-circle-off",
            onSelect() {
              batchUpdateStatus(0);
            },
          },
          {
            label: "批量设置分类",
            icon: "i-lucide-folder-pen",
            onSelect() {
              openBatchCategoryModal();
            },
          },
          {
            label: "批量删除",
            color: "error",
            icon: "i-lucide-trash-2",
            onSelect() {
              batchDelete();
            },
          },
        ],
      ]
    : [];

  return [
    ...copyTextItems,
    [
      {
        label: row.getIsSelected() ? "取消选中该行" : "选中该行",
        icon: "i-lucide-square-check",
        onSelect() {
          row.toggleSelected(!row.getIsSelected());
        },
      },
    ],
    [
      {
        type: "label",
        label: "操作",
      },
      {
        label: "编辑资源",
        icon: "i-lucide-edit",
        onSelect() {
          openEditModal(row.original);
        },
      },
      {
        label: "复制资源ID",
        icon: "i-lucide-copy",
        onSelect() {
          navigator.clipboard.writeText(row.original.id);
          toast.add({
            title: `资源ID ${row.original.id} 已复制`,
            color: "success",
          });
        },
      },
      {
        label: row.original.status === 1 ? "禁用资源" : "启用资源",
        icon:
          row.original.status === 1
            ? "i-lucide-circle-off"
            : "i-lucide-circle-check",
        onSelect() {
          toggleStatus(row.original);
        },
      },
      {
        label: "删除资源",
        color: "error",
        icon: "i-lucide-trash-2",
        onSelect() {
          deleteSource(row.original.id);
        },
      },
    ],
    ...batchItems,
  ];
}

function onContextmenu(_e: Event, row: TableRow<Source>) {
  selectedText.value = window.getSelection()?.toString().trim() || "";
  items.value = getRowItems(row);
}
</script>

<template>
  <div class="flex items-center justify-between mb-3">
    <h2 class="text-lg font-medium">资源管理</h2>
    <div class="flex items-center gap-3">
      <UButton
        color="neutral"
        variant="soft"
        icon="i-lucide-file-up"
        @click="showImportModal = true"
      >
        导入
      </UButton>
      <UButton color="primary" icon="i-lucide-plus" @click="openAddModal">
        添加资源
      </UButton>
    </div>
  </div>

  <div
    class="flex flex-col sm:flex-row sm:justify-end max-sm:items-end gap-3 mb-3"
  >
    <UInput
      v-model="keyword"
      type="text"
      placeholder="搜索资源名称、链接或 ID"
      class="max-w-md w-full"
      @keyup.enter="handleFilterChange"
    />
    <div class="flex items-center gap-3">
      <USelect
        v-model="filterCid"
        class="min-w-30"
        :items="[
          { label: '全部分类', value: FILTER_ALL },
          ...categories.map((cat) => ({
            label: cat.name,
            value: cat.id.toString(),
          })),
        ]"
        @change="handleFilterChange"
      />
      <UDropdownMenu
        :items="
          table?.tableApi
            ?.getAllColumns()
            .filter((column) => column.getCanHide())
            .map((column) => ({
              label: column.id,
              type: 'checkbox' as const,
              checked: column.getIsVisible(),
              onUpdateChecked(checked: boolean) {
                table?.tableApi
                  ?.getColumn(column.id)
                  ?.toggleVisibility(!!checked);
              },
              onSelect(e: Event) {
                e.preventDefault();
              },
            }))
        "
        :content="{ align: 'end' }"
      >
        <UButton
          label="显示/隐藏列"
          color="neutral"
          variant="outline"
          trailing-icon="i-lucide-chevron-down"
        />
      </UDropdownMenu>
    </div>
  </div>

  <UCard
    :ui="{
      body: 'sm:p-0 p-0',
    }"
  >
    <div @contextmenu.capture="onContextCapture">
      <UContextMenu :items="items">
        <UTable
          @hover="() => {}"
          @contextmenu="onContextmenu"
          ref="table"
          v-model:column-visibility="columnVisibility"
          v-model:row-selection="rowSelection"
          :data="isLoading ? [] : sources"
          :loading="isLoading"
          :columns="columns"
          :get-row-id="(row: Source) => row.id"
        >
          <template #select-header="{ table }">
            <UCheckbox
              :model-value="
                table.getIsSomePageRowsSelected()
                  ? 'indeterminate'
                  : table.getIsAllPageRowsSelected()
              "
              aria-label="全选"
              @update:model-value="
                (value: boolean | 'indeterminate') =>
                  table.toggleAllPageRowsSelected(!!value)
              "
            />
          </template>
          <template #select-cell="{ row }">
            <UCheckbox
              :model-value="row.getIsSelected()"
              aria-label="选择该行"
              @update:model-value="
                (value: boolean | 'indeterminate') =>
                  row.toggleSelected(!!value)
              "
            />
          </template>
          <template #id-cell="{ row }">
            {{ row.original.id }}
          </template>
          <template #title-cell="{ row }">
            <NuxtLink
              :to="`/source/${row.original.id}`"
              target="_blank"
              class="inline-flex items-center gap-1 hover:underline"
            >
              <UIcon
                v-if="row.original.isSelf"
                name="i-lucide-user-star"
                class="size-3 shrink-0 text-primary"
              />
              {{ row.original.title }}
            </NuxtLink>
          </template>
          <template #category-cell="{ row }">
            {{ categoryLabel(row.original.cid) }}
          </template>
          <template #url-cell="{ row }">
            <a
              :href="row.original.url"
              target="_blank"
              :title="row.original.url"
            >
              {{ row.original.url }}
            </a>
          </template>
          <template #createdAt-cell="{ row }">
            {{ new Date(row.original.createdAt).toLocaleString("zh-CN") }}
          </template>
          <template #status-cell="{ row }">
            <UButton
              size="sm"
              :color="row.original.status === 1 ? 'success' : 'neutral'"
              variant="subtle"
              :icon="
                row.original.status === 1
                  ? 'i-lucide-check'
                  : 'i-lucide-circle-off'
              "
              @click="toggleStatus(row.original)"
            >
              {{ row.original.status === 1 ? "启用" : "禁用" }}
            </UButton>
          </template>
          <template #actions-cell="{ row }">
            <div class="flex items-center justify-center gap-2">
              <UButton
                color="neutral"
                variant="ghost"
                square
                size="sm"
                icon="i-lucide-pencil"
                title="编辑"
                aria-label="编辑"
                @click="openEditModal(row.original)"
              />
              <UButton
                color="error"
                variant="ghost"
                square
                size="sm"
                icon="i-lucide-trash-2"
                title="删除"
                aria-label="删除"
                @click="deleteSource(row.original.id)"
              />
            </div>
          </template>
          <template #empty>
            <div v-if="isLoading" class="flex flex-col items-center gap-2 py-8">
              <Loader2 class="w-6 h-6 text-primary-500 animate-spin" />
              <p class="text-muted text-sm mt-2">加载中...</p>
            </div>
            <p v-else class="text-center text-muted py-12">暂无资源</p>
          </template>
        </UTable>
      </UContextMenu>
    </div>

    <div
      v-if="selectedIds.length"
      class="flex flex-wrap items-center gap-2 px-2 py-3 border-t border-default"
    >
      <span class="text-sm text-muted">已选 {{ selectedIds.length }} 项</span>
      <UButton
        size="sm"
        color="success"
        variant="soft"
        icon="i-lucide-circle-check"
        :loading="batchOperating"
        @click="batchUpdateStatus(1)"
      >
        批量启用
      </UButton>
      <UButton
        size="sm"
        color="neutral"
        variant="soft"
        icon="i-lucide-circle-off"
        :loading="batchOperating"
        @click="batchUpdateStatus(0)"
      >
        批量禁用
      </UButton>
      <UButton
        size="sm"
        color="primary"
        variant="soft"
        icon="i-lucide-folder-pen"
        :loading="batchOperating"
        @click="openBatchCategoryModal"
      >
        批量设置分类
      </UButton>
      <UButton
        size="sm"
        color="error"
        variant="soft"
        icon="i-lucide-trash-2"
        :loading="batchOperating"
        @click="batchDelete"
      >
        批量删除
      </UButton>
      <UButton
        size="sm"
        color="neutral"
        variant="ghost"
        :disabled="batchOperating"
        @click="clearSelection"
      >
        取消选择
      </UButton>
    </div>

    <AdminPagination
      class="border-t border-default"
      :current-page="currentPage"
      :total-pages="totalPages"
      :total="total"
      item-label="个资源"
      @page-change="goToPage"
    />
  </UCard>

  <UModal
    v-model:open="showAddModal"
    title="添加资源"
    :dismissible="false"
    @close="closeAddModal"
    :ui="{
      footer: 'justify-end',
      content: 'max-w-2xl',
    }"
  >
    <template #body>
      <UAlert
        v-if="error"
        color="error"
        variant="soft"
        :title="error"
        class="mb-4"
      />
      <div class="space-y-4">
        <div>
          <label class="block text-color-400 text-sm mb-2" for="new-cid"
            >资源分类</label
          >
          <USelect
            id="new-cid"
            v-model="newCid"
            class="w-full"
            :items="[
              { label: '无分类', value: NO_CATEGORY },
              ...categories.map((cat) => ({
                label: cat.name,
                value: cat.id.toString(),
              })),
            ]"
          />
        </div>
        <div>
          <label class="block text-color-400 text-sm mb-2" for="new-title"
            >资源名称 *</label
          >
          <UInput
            id="new-title"
            v-model="newTitle"
            type="text"
            placeholder="请输入资源名称"
            class="w-full"
          />
        </div>
        <div>
          <div class="flex gap-2 mb-2 items-center">
            <label class="block text-color-400 text-sm flex-1"
              >资源地址 *</label
            >
            <UButton
              size="sm"
              color="neutral"
              variant="soft"
              icon="i-lucide-plus"
              @click="addUrlInput"
            >
              添加地址
            </UButton>
          </div>
          <div class="space-y-2 sm:space-y-1">
            <div
              v-for="(urlInput, index) in newUrls"
              :key="rowKey(urlInput)"
              class="flex flex-col sm:flex-row gap-2 sm:gap-1 sm:items-center"
            >
              <UInput
                v-model="urlInput.value"
                type="text"
                :placeholder="`网盘链接 ${index + 1}`"
                class="w-full sm:flex-1"
                size="sm"
              />
              <div class="flex gap-2 sm:gap-1">
                <UButton
                  size="sm"
                  color="neutral"
                  variant="soft"
                  icon="i-lucide-clipboard"
                  class="flex-1 sm:flex-none justify-center"
                  :aria-label="`粘贴地址 ${index + 1}`"
                  @click="pasteAndPurifyAt(index)"
                  :ui="{
                    leadingIcon: 'sm:hidden',
                  }"
                >
                  粘贴
                </UButton>
                <UButton
                  size="sm"
                  color="neutral"
                  variant="soft"
                  icon="i-lucide-sparkles"
                  class="flex-1 sm:flex-none justify-center"
                  :aria-label="`净化地址 ${index + 1}`"
                  @click="purifyCurrentAt(index)"
                  :ui="{
                    leadingIcon: 'sm:hidden',
                  }"
                >
                  净化
                </UButton>
                <UButton
                  v-if="newUrls.length > 1"
                  size="sm"
                  color="error"
                  variant="soft"
                  square
                  icon="i-lucide-x"
                  :aria-label="`删除地址 ${index + 1}`"
                  @click="removeUrlInput(index)"
                />
              </div>
            </div>
          </div>
        </div>
        <div>
          <label class="block text-color-400 text-sm mb-2">资源介绍</label>
          <LazyEditor v-model="newDescription" placeholder="资源说明，可选" />
        </div>
        <UCheckbox
          id="newIsSelf"
          v-model="newIsSelf"
          label="是自己的资源，搜索结果靠前"
        />
      </div>
    </template>
    <template #footer>
      <div class="flex gap-4">
        <UButton color="neutral" variant="soft" @click="closeAddModal">
          取消
        </UButton>
        <UButton
          color="primary"
          :loading="isAddingSource"
          :disabled="isAddingSource"
          @click="addSource"
        >
          {{ isAddingSource ? "添加中..." : "添加" }}
        </UButton>
      </div>
    </template>
  </UModal>

  <UModal
    v-model:open="showDuplicateModal"
    title="资源地址已存在"
    :dismissible="false"
    :ui="{
      footer: 'justify-end',
    }"
  >
    <template #body>
      <UAlert
        color="warning"
        variant="soft"
        icon="i-lucide-triangle-alert"
        :title="
          duplicateList.length > 1
            ? `输入的资源地址中有 ${duplicateList.length} 个已存在，请选择处理方式`
            : '输入的资源地址已存在于以下资源，请选择处理方式'
        "
        class="mb-4"
      />
      <div class="space-y-3 text-sm break-all max-h-60 overflow-y-auto">
        <div
          v-for="dup in duplicateList"
          :key="dup.id"
          class="border-b border-default pb-2 last:border-b-0 last:pb-0"
        >
          <p><span class="text-color-500">资源 ID：</span>{{ dup.id }}</p>
          <p><span class="text-color-500">资源名称：</span>{{ dup.title }}</p>
          <p class="text-xs">
            <span class="text-color-500">资源地址：</span>{{ dup.url }}
          </p>
        </div>
      </div>
    </template>
    <template #footer>
      <div class="flex flex-wrap justify-end gap-3">
        <UButton
          color="primary"
          icon="i-lucide-refresh-cw"
          :loading="duplicateSubmitting"
          :disabled="duplicateSubmitting"
          @click="resolveDuplicate({ updateExisting: true })"
        >
          更新资源信息
        </UButton>
        <UButton
          color="error"
          variant="soft"
          icon="i-lucide-plus"
          :loading="duplicateSubmitting"
          :disabled="duplicateSubmitting"
          @click="resolveDuplicate({ force: true })"
        >
          强制继续添加
        </UButton>
        <UButton
          color="primary"
          variant="soft"
          icon="i-lucide-skip-forward"
          :loading="duplicateSubmitting"
          :disabled="duplicateSubmitting"
          @click="resolveDuplicate({ skipDuplicates: true })"
        >
          跳过重复
        </UButton>
        <UButton
          color="neutral"
          variant="soft"
          :disabled="duplicateSubmitting"
          @click="closeDuplicateModal"
        >
          取消
        </UButton>
      </div>
    </template>
  </UModal>

  <UModal
    v-model:open="showEditModal"
    title="编辑资源"
    :dismissible="false"
    @close="closeEditModal"
    :ui="{
      footer: 'justify-end',
      content: 'max-w-2xl',
    }"
  >
    <template #body>
      <UAlert
        v-if="error"
        color="error"
        variant="soft"
        :title="error"
        class="mb-4"
      />
      <div class="space-y-4">
        <div>
          <label class="block text-color-400 text-sm mb-2" for="edit-cid"
            >资源分类 *</label
          >
          <USelect
            id="edit-cid"
            v-model="editCid"
            class="w-full"
            :items="[
              { label: '无分类', value: NO_CATEGORY },
              ...categories.map((cat) => ({
                label: cat.name,
                value: cat.id.toString(),
              })),
            ]"
          />
        </div>
        <div>
          <label class="block text-color-400 text-sm mb-2" for="edit-title"
            >资源名称 *</label
          >
          <UInput
            id="edit-title"
            v-model="editTitle"
            type="text"
            placeholder="请输入资源名称"
            class="w-full"
          />
        </div>
        <div>
          <div class="flex gap-2 mb-2 items-center">
            <label class="block text-color-400 text-sm flex-1" for="edit-url"
              >资源地址 *</label
            >
            <UButton
              size="sm"
              color="neutral"
              variant="soft"
              icon="i-lucide-clipboard"
              @click="pasteAndPurifyEdit"
            >
              粘贴
            </UButton>
            <UButton
              size="sm"
              color="neutral"
              variant="soft"
              icon="i-lucide-sparkles"
              @click="purifyCurrentEdit"
            >
              净化
            </UButton>
          </div>
          <UInput
            id="edit-url"
            v-model="editUrl"
            type="text"
            placeholder="请输入网盘链接"
            class="w-full"
          />
        </div>
        <div>
          <label class="block text-color-400 text-sm mb-2">资源介绍</label>
          <LazyEditor v-model="editDescription" placeholder="资源说明，可选" />
        </div>
        <div>
          <div class="flex items-center justify-between mb-2">
            <label class="block text-color-400 text-sm">目录</label>
            <UButton
              type="button"
              size="sm"
              color="neutral"
              variant="soft"
              icon="i-lucide-folder"
              :loading="menuLoading"
              :disabled="menuLoading"
              @click="fetchMenu"
            >
              {{ menuLoading ? "获取中..." : "获取目录" }}
            </UButton>
          </div>
          <UTextarea
            v-model="editMenu"
            :rows="5"
            placeholder="点击右上角按钮获取网盘目录，也可手动编辑"
            class="font-mono text-xs w-full"
          />
        </div>
        <UCheckbox
          id="editIsSelf"
          v-model="editIsSelf"
          label="是自己的资源，搜索结果靠前"
        />
      </div>
    </template>
    <template #footer>
      <div class="flex gap-4">
        <UButton color="neutral" variant="soft" @click="closeEditModal">
          取消
        </UButton>
        <UButton
          color="primary"
          :loading="isSaving"
          :disabled="isSaving"
          @click="saveEdit"
        >
          {{ isSaving ? "保存中..." : "保存" }}
        </UButton>
      </div>
    </template>
  </UModal>

  <ImportSourceModal
    v-model:open="showImportModal"
    :categories="categories"
    @imported="loadSources"
  />

  <BatchCategoryModal
    v-model:open="showBatchCategoryModal"
    :categories="categories"
    :selected-count="selectedIds.length"
    :loading="batchOperating"
    @confirm="batchSetCategory"
  />
</template>
