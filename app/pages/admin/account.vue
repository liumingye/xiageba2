<script setup lang="ts">
import { getApiErrorMessage } from "~/utils/apiError";
import { ref, computed, onMounted, onBeforeUnmount } from "vue";
import { get, post, put, del } from "~/utils/request";
import { Loader2, KeyRound, UserCog, QrCode } from "@lucide/vue";
import DirPickerModal from "~/components/admin/DirPickerModal.vue";
import { getPanTypeLabel, PAN_TYPE_OPTIONS } from "~/utils/pan";

useSeoMeta({
  title: "账号管理",
});

interface AccountListItem {
  id: number;
  type: string;
  name: string;
  tempDir: string;
  status: number;
  hasCookie: boolean;
  hasRefreshToken: boolean;
  hasAccessToken: boolean;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string | null;
}

interface AccountFormData {
  id?: number;
  type: "quark" | "baidu" | "uc" | "xunlei" | "guangya" | "c139";
  cookie: string;
  refreshToken: string;
  accessToken: string;
  expiresAt: string;
  tempDir: string;
  status: number;
}

const toast = useToast();

const accounts = ref<AccountListItem[]>([]);
const loading = ref(false);

// 添加/编辑弹窗
const showForm = ref(false);
const isSavingForm = ref(false);
const formData = ref<AccountFormData>(getEmptyForm());
const formIsEdit = computed(() => formData.value.id !== undefined);

// 目录选择弹窗
const showDirPicker = ref(false);

// 账号检测状态
const checking = ref<Record<number, boolean>>({});

// 百度 OAuth2
const baiduOauthUrl = ref("");
const baiduOauthCodeVerifier = ref("");
const baiduOauthCode = ref("");
const gettingOauthUrl = ref(false);
const gettingOauthToken = ref(false);

// 扫码登录（夸克 / UC / 百度）
const QR_LOGIN_TYPES = ["quark", "uc", "baidu"];
const showQr = ref(false);
const qrLoading = ref(false);
const qrImage = ref("");
const qrStatus = ref<"pending" | "scanned" | "confirmed" | "expired" | "error">(
  "pending",
);
const qrErrorMsg = ref("");
let qrPollTimer: ReturnType<typeof setTimeout> | null = null;
// 扫码成功后「停留 1.2s 再关弹窗」的定时器，也要随页面卸载清掉
let qrCloseTimer: ReturnType<typeof setTimeout> | null = null;
let qrSessionId = "";

const canQrLogin = computed(() => QR_LOGIN_TYPES.includes(formData.value.type));

const openQrLogin = async () => {
  showQr.value = true;
  qrLoading.value = true;
  qrImage.value = "";
  qrStatus.value = "pending";
  qrErrorMsg.value = "";
  stopQrTimers();

  try {
    const data = await post("/api/admin/pan-qr", {
      action: "create",
      type: formData.value.type,
    });
    // 请求在途时弹窗已关 / 页面已卸载：不再启动轮询
    if (!showQr.value) return;
    qrSessionId = data.sessionId;
    qrImage.value = data.qrcode;
    qrLoading.value = false;
    startQrPolling();
  } catch (e: any) {
    if (!showQr.value) return;
    qrLoading.value = false;
    qrStatus.value = "error";
    qrErrorMsg.value = getApiErrorMessage(e, "获取二维码失败，请重试");
  }
};

const startQrPolling = () => {
  stopQrPolling();
  qrPollTimer = setTimeout(pollQrStatus, 2000);
};

const stopQrPolling = () => {
  if (qrPollTimer) {
    clearTimeout(qrPollTimer);
    qrPollTimer = null;
  }
};

const stopQrTimers = () => {
  stopQrPolling();
  if (qrCloseTimer) {
    clearTimeout(qrCloseTimer);
    qrCloseTimer = null;
  }
};

const pollQrStatus = async () => {
  const sessionId = qrSessionId;
  try {
    const data = await post("/api/admin/pan-qr", {
      action: "poll",
      sessionId,
    });

    // 请求在途时弹窗被关 / 页面被卸载 / 重新生成了二维码：这次结果作废，也不再续轮询
    if (!showQr.value || sessionId !== qrSessionId) return;

    if (data.status === "confirmed") {
      qrStatus.value = "confirmed";
      formData.value.cookie = data.cookie || "";
      toast.add({
        title: "扫码成功，Cookie 已回填",
        icon: "i-lucide-check",
        color: "success",
        duration: 2000,
      });
      // 稍作停留让用户看到成功态，再自动关闭
      qrCloseTimer = setTimeout(() => {
        qrCloseTimer = null;
        closeQrLogin();
      }, 1200);
      return;
    }
    if (data.status === "expired") {
      qrStatus.value = "expired";
      qrErrorMsg.value = "二维码已过期，请重新生成";
      return;
    }
    if (data.status === "error") {
      qrStatus.value = "error";
      qrErrorMsg.value = data.message || "登录失败，请重试";
      return;
    }
    if (data.status === "scanned") {
      qrStatus.value = "scanned";
    }
    // pending / scanned 继续轮询
    startQrPolling();
  } catch (e) {
    if (!showQr.value || sessionId !== qrSessionId) return;
    // 会话过期（404）等：提示重新生成
    qrStatus.value = "error";
    qrErrorMsg.value = getApiErrorMessage(e, "轮询失败，请重新生成二维码");
  }
};

const closeQrLogin = () => {
  stopQrTimers();
  showQr.value = false;
};

// 扫码弹窗开着时切到别的后台页：停掉轮询，否则会一直 POST /api/admin/pan-qr 直到服务端会话过期
onBeforeUnmount(closeQrLogin);

function getEmptyForm(): AccountFormData {
  return {
    type: "quark",
    cookie: "",
    refreshToken: "",
    accessToken: "",
    expiresAt: "",
    tempDir: "",
    status: 1,
  };
}

const loadAccounts = async () => {
  loading.value = true;
  try {
    const data = await get("/api/admin/accounts");
    accounts.value = data.data || [];
  } catch {
    // 401 已由拦截器处理
  } finally {
    loading.value = false;
  }
};

const openAddForm = () => {
  formData.value = getEmptyForm();
  baiduOauthUrl.value = "";
  baiduOauthCodeVerifier.value = "";
  baiduOauthCode.value = "";
  showForm.value = true;
};

const openEditForm = async (account: AccountListItem) => {
  try {
    const data = await get(`/api/admin/accounts/${account.id}`);
    const a = data.data;
    formData.value = {
      id: a.id,
      type: a.type,
      cookie: a.cookie || "",
      refreshToken: a.refreshToken || "",
      accessToken: a.accessToken || "",
      expiresAt: a.expiresAt || "",
      tempDir: a.tempDir || "",
      status: a.status,
    };
    baiduOauthUrl.value = "";
    baiduOauthCodeVerifier.value = "";
    baiduOauthCode.value = "";
    showForm.value = true;
  } catch {
    toast.add({
      title: "获取账号信息失败",
      icon: "i-lucide-x",
      color: "error",
      duration: 2000,
    });
  }
};

const closeForm = () => {
  showForm.value = false;
  // 表单弹窗关了，叠在上面的扫码弹窗（若开着）一并关掉，顺便停轮询
  closeQrLogin();
};

const saveForm = async () => {
  const f = formData.value;

  // 校验
  if ((f.type === "quark" || f.type === "uc") && !f.cookie) {
    toast.add({
      title: "请填写 Cookie",
      icon: "i-lucide-x",
      color: "error",
      duration: 2000,
    });
    return;
  }
  if (f.type === "baidu" && !f.cookie) {
    toast.add({
      title: "请填写 Cookie",
      icon: "i-lucide-x",
      color: "error",
      duration: 2000,
    });
    return;
  }
  if (f.type === "c139" && !f.cookie) {
    toast.add({
      title: "请填写 Cookie",
      icon: "i-lucide-x",
      color: "error",
      duration: 2000,
    });
    return;
  }
  if (f.type === "xunlei" && !f.refreshToken) {
    toast.add({
      title: "请填写 Refresh Token",
      icon: "i-lucide-x",
      color: "error",
      duration: 2000,
    });
    return;
  }
  if (f.type === "guangya" && !f.refreshToken) {
    toast.add({
      title: "请填写 Refresh Token",
      icon: "i-lucide-x",
      color: "error",
      duration: 2000,
    });
    return;
  }

  isSavingForm.value = true;
  try {
    const payload: Record<string, any> = {
      type: f.type,
      cookie: f.cookie,
      refreshToken: f.refreshToken,
      accessToken: f.accessToken,
      expiresAt: f.expiresAt || null,
      tempDir: f.tempDir,
      status: f.status,
    };

    if (f.id) {
      await put(`/api/admin/accounts/${f.id}`, payload);
      toast.add({
        title: "账号已更新",
        icon: "i-lucide-check",
        color: "success",
        duration: 2000,
      });
    } else {
      await post("/api/admin/accounts", payload);
      toast.add({
        title: "账号已添加",
        icon: "i-lucide-check",
        color: "success",
        duration: 2000,
      });
    }
    showForm.value = false;
    await loadAccounts();
  } catch (e) {
    toast.add({
      title: getApiErrorMessage(e, "保存失败"),
      icon: "i-lucide-x",
      color: "error",
    });
  } finally {
    isSavingForm.value = false;
  }
};

const deleteAccount = async (account: AccountListItem) => {
  if (
    !confirm(`确定删除 ${getPanTypeLabel(account.type)} 账号 #${account.id}？`)
  )
    return;
  try {
    await del(`/api/admin/accounts/${account.id}`);
    toast.add({
      title: "账号已删除",
      icon: "i-lucide-check",
      color: "success",
      duration: 2000,
    });
    await loadAccounts();
  } catch (e) {
    toast.add({
      title: getApiErrorMessage(e, "删除失败"),
      icon: "i-lucide-x",
      color: "error",
    });
  }
};

const toggleStatus = async (account: AccountListItem) => {
  const newStatus = account.status === 1 ? 0 : 1;
  try {
    await put(`/api/admin/accounts/${account.id}`, { status: newStatus });
    account.status = newStatus;
    toast.add({
      title: newStatus === 1 ? "账号已启用" : "账号已停用",
      icon: "i-lucide-check",
      color: "success",
      duration: 2000,
    });
  } catch (e) {
    toast.add({
      title: getApiErrorMessage(e, "状态更新失败"),
      icon: "i-lucide-x",
      color: "error",
    });
  }
};

const checkAccount = async (account: AccountListItem) => {
  checking.value[account.id] = true;
  try {
    const data = await get(`/api/admin/check-account?accountId=${account.id}`);
    const label = getPanTypeLabel(account.type);
    if (data.success) {
      toast.add({
        title: `${label}账号 #${account.id} 有效`,
        icon: "i-lucide-check",
        color: "success",
        duration: 2000,
      });
    } else {
      toast.add({
        title: `${label}账号 #${account.id} 无效：${data.message || "未知错误"}`,
        icon: "i-lucide-x",
        color: "error",
        duration: 2000,
      });
    }
  } catch {
    toast.add({
      title: "检测失败，请重试",
      icon: "i-lucide-x",
      color: "error",
      duration: 2000,
    });
  } finally {
    checking.value[account.id] = false;
  }
};

const openDirPicker = () => {
  // 添加模式：校验临时凭证是否填写
  if (!formData.value.id) {
    const t = formData.value.type;
    if (t === "quark" || t === "uc" || t === "baidu" || t === "c139") {
      if (!formData.value.cookie) {
        toast.add({
          title: "请先填写 Cookie",
          icon: "i-lucide-x",
          color: "error",
          duration: 2000,
        });
        return;
      }
    } else if (t === "xunlei" || t === "guangya") {
      if (!formData.value.refreshToken) {
        toast.add({
          title: "请先填写 Refresh Token",
          icon: "i-lucide-x",
          color: "error",
          duration: 2000,
        });
        return;
      }
    }
  }
  showDirPicker.value = true;
};

const handleDirSelect = (id: string) => {
  formData.value.tempDir = id;
  showDirPicker.value = false;
};

// 百度 OAuth2
const getBaiduOauthUrl = async () => {
  gettingOauthUrl.value = true;
  try {
    const data = await post("/api/admin/baidu/oauth-authorize");
    baiduOauthUrl.value = data.url;
    baiduOauthCodeVerifier.value = data.codeVerifier;
    baiduOauthCode.value = "";
    window.open(data.url, "_blank");
  } catch {
    toast.add({
      title: "获取授权链接失败",
      icon: "i-lucide-x",
      color: "error",
      duration: 2000,
    });
  } finally {
    gettingOauthUrl.value = false;
  }
};

const getBaiduOauthToken = async () => {
  if (!baiduOauthCode.value.trim()) {
    toast.add({
      title: "请先填写授权码",
      icon: "i-lucide-x",
      color: "error",
      duration: 2000,
    });
    return;
  }
  gettingOauthToken.value = true;
  try {
    const data = await post("/api/admin/baidu/oauth-token", {
      code: baiduOauthCode.value.trim(),
      codeVerifier: baiduOauthCodeVerifier.value,
    });
    if (data.accessToken) {
      formData.value.accessToken = data.accessToken;
      formData.value.refreshToken = data.refreshToken || "";
      formData.value.expiresAt = data.expiresAt || null;
      toast.add({
        title: "获取 Token 成功",
        icon: "i-lucide-check",
        color: "success",
        duration: 2000,
      });
      baiduOauthUrl.value = "";
      baiduOauthCodeVerifier.value = "";
      baiduOauthCode.value = "";
    } else {
      toast.add({
        title: "获取 Token 失败",
        icon: "i-lucide-x",
        color: "error",
        duration: 2000,
      });
    }
  } catch {
    toast.add({
      title: "获取 Token 失败",
      icon: "i-lucide-x",
      color: "error",
      duration: 2000,
    });
  } finally {
    gettingOauthToken.value = false;
  }
};

onMounted(async () => {
  await loadAccounts();
});

// 按类型分组
const groupedAccounts = computed(() => {
  const groups: Record<string, AccountListItem[]> = {};
  for (const a of accounts.value) {
    (groups[a.type] ??= []).push(a);
  }
  return groups;
});

const TYPE_ORDER = ["quark", "baidu", "uc", "xunlei", "guangya", "c139"];
</script>

<template>
  <div class="flex items-center justify-between mb-6">
    <h2 class="text-lg font-medium">账号管理</h2>
    <UButton color="primary" icon="i-lucide-plus" @click="openAddForm">
      添加账号
    </UButton>
  </div>

  <!-- 加载中 -->
  <div
    v-if="loading"
    class="flex items-center justify-center py-20 text-color-500"
  >
    <Loader2 class="w-6 h-6 animate-spin mr-2" />
    加载中...
  </div>

  <!-- 空状态 -->
  <div
    v-else-if="accounts.length === 0"
    class="flex flex-col items-center justify-center py-20 text-color-500"
  >
    <UserCog class="w-12 h-12 mb-3 text-muted" />
    <p class="text-sm">暂无网盘账号，点击「添加账号」开始配置</p>
  </div>

  <!-- 账号列表（按类型分组） -->
  <div v-else class="space-y-6">
    <div v-for="type in TYPE_ORDER" :key="type" v-show="groupedAccounts[type]">
      <h3 class="text-sm mb-3 px-1">
        {{ getPanTypeLabel(type) }}
        <span>({{ groupedAccounts[type]?.length || 0 }})</span>
      </h3>
      <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <UCard
          v-for="account in groupedAccounts[type]"
          :key="account.id"
          :ui="{
            root: account.status === 0 ? 'opacity-50' : '',
            body: 'p-4',
          }"
        >
          <div class="flex items-start justify-between mb-3">
            <div class="flex items-center gap-2 min-w-0">
              <UBadge
                :color="account.status === 1 ? 'success' : 'neutral'"
                class="shrink-0 font-mono"
              >
                #{{ account.id }}
              </UBadge>
              <span
                v-if="account.name"
                class="text-sm truncate"
                :title="account.name"
              >
                {{ account.name }}
              </span>
              <UBadge
                :color="account.status === 1 ? 'success' : 'neutral'"
                variant="soft"
                class="shrink-0"
              >
                {{ account.status === 1 ? "启用" : "停用" }}
              </UBadge>
            </div>
            <div class="flex items-center gap-1">
              <UButton
                color="neutral"
                variant="ghost"
                square
                size="sm"
                icon="i-lucide-check"
                :loading="checking[account.id]"
                :disabled="checking[account.id]"
                title="检测账号"
                aria-label="检测账号"
                @click="checkAccount(account)"
              />
              <UButton
                color="neutral"
                variant="ghost"
                square
                size="sm"
                icon="i-lucide-pencil"
                title="编辑"
                aria-label="编辑"
                @click="openEditForm(account)"
              />
              <UButton
                color="neutral"
                variant="ghost"
                square
                size="sm"
                :icon="
                  account.status === 1 ? 'i-lucide-power' : 'i-lucide-power-off'
                "
                :title="account.status === 1 ? '停用' : '启用'"
                :aria-label="account.status === 1 ? '停用' : '启用'"
                @click="toggleStatus(account)"
              />
              <UButton
                color="error"
                variant="ghost"
                square
                size="sm"
                icon="i-lucide-trash-2"
                title="删除"
                aria-label="删除"
                @click="deleteAccount(account)"
              />
            </div>
          </div>

          <div class="space-y-1.5 text-xs">
            <div
              v-if="type !== 'xunlei' && type !== 'guangya'"
              class="flex items-center gap-2 text-color-500"
            >
              <span class="w-16 shrink-0">Cookie</span>
              <span
                :class="account.hasCookie ? 'text-green-400' : 'text-red-400'"
              >
                {{ account.hasCookie ? "已配置" : "未配置" }}
              </span>
            </div>
            <div
              v-if="type === 'baidu' || type === 'xunlei' || type === 'guangya'"
              class="flex items-center gap-2 text-color-500"
            >
              <span class="w-16 shrink-0">Token</span>
              <span
                :class="
                  account.hasRefreshToken ? 'text-green-400' : 'text-red-400'
                "
              >
                {{ account.hasRefreshToken ? "已配置" : "未配置" }}
              </span>
            </div>
            <div class="flex items-center gap-2 text-color-500">
              <span class="w-16 shrink-0">临时目录</span>
              <span
                class="truncate text-color-400 font-mono"
                :title="account.tempDir"
              >
                {{ account.tempDir || "未配置" }}
              </span>
            </div>
            <div
              v-if="account.expiresAt"
              class="flex items-center gap-2 text-color-500"
            >
              <span class="w-16 shrink-0">过期时间</span>
              <span class="text-color-400">
                {{ new Date(account.expiresAt).toLocaleString() }}
              </span>
            </div>
          </div>
        </UCard>
      </div>
    </div>
  </div>

  <!-- 添加/编辑弹窗 -->
  <UModal
    :open="showForm"
    :title="formIsEdit ? '编辑账号' : '添加账号'"
    :dismissible="false"
    @update:open="
      (v) => {
        if (!v) closeForm();
      }
    "
    :ui="{
      footer: 'justify-end',
    }"
  >
    <template #body>
      <div class="space-y-4">
        <!-- 网盘类型 -->
        <div>
          <label class="block text-color-400 text-sm mb-2" for="form-type"
            >网盘类型</label
          >
          <USelect
            id="form-type"
            v-model="formData.type"
            value-key="value"
            :items="PAN_TYPE_OPTIONS"
            :disabled="formIsEdit"
            class="w-full"
          />
        </div>

        <!-- Cookie -->
        <div v-if="formData.type !== 'xunlei' && formData.type !== 'guangya'">
          <div class="flex items-center justify-between mb-2">
            <label class="block text-color-400 text-sm" for="form-cookie"
              >Cookie</label
            >
            <UButton
              v-if="canQrLogin"
              color="neutral"
              variant="soft"
              size="xs"
              icon="i-lucide-qr-code"
              @click="openQrLogin"
            >
              扫码登录
            </UButton>
          </div>
          <UTextarea
            id="form-cookie"
            v-model="formData.cookie"
            :rows="3"
            placeholder="粘贴 Cookie"
            class="font-mono text-xs w-full"
          />
        </div>

        <!-- 百度 OAuth2 -->
        <div
          v-if="formData.type === 'baidu'"
          class="p-4 rounded-lg border border-muted space-y-3"
        >
          <div class="flex items-center gap-2 text-sm text-muted">
            <KeyRound class="w-4 h-4" />
            <span>OAuth2 授权获取 Token</span>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <UButton
              color="neutral"
              variant="soft"
              icon="i-lucide-link-2"
              :loading="gettingOauthUrl"
              :disabled="gettingOauthUrl"
              @click="getBaiduOauthUrl"
            >
              {{ gettingOauthUrl ? "获取中..." : "获取授权链接" }}
            </UButton>
          </div>
          <div v-if="baiduOauthUrl" class="flex items-center gap-2">
            <UInput
              v-model="baiduOauthCode"
              type="text"
              placeholder="粘贴授权码 (code)"
              class="flex-1"
            />
            <UButton
              color="success"
              icon="i-lucide-check"
              :loading="gettingOauthToken"
              :disabled="gettingOauthToken || !baiduOauthCode.trim()"
              @click="getBaiduOauthToken"
            >
              {{ gettingOauthToken ? "获取中..." : "获取 Token" }}
            </UButton>
          </div>
        </div>

        <!-- Refresh Token -->
        <div
          v-if="
            formData.type === 'baidu' ||
            formData.type === 'xunlei' ||
            formData.type === 'guangya'
          "
        >
          <label class="block text-color-400 text-sm mb-2" for="form-refresh"
            >Refresh Token</label
          >
          <UTextarea
            id="form-refresh"
            v-model="formData.refreshToken"
            :rows="2"
            placeholder="粘贴 Refresh Token"
            class="font-mono text-xs w-full"
          />
        </div>

        <!-- 临时目录 -->
        <div>
          <label class="block text-color-400 text-sm mb-2" for="form-tempdir"
            >临时资源目录</label
          >
          <div class="flex gap-2">
            <UInput
              id="form-tempdir"
              v-model="formData.tempDir"
              type="text"
              placeholder="输入目录 ID 或路径"
              class="flex-1"
            />
            <UButton
              color="neutral"
              variant="soft"
              icon="i-lucide-folder-open"
              title="从网盘选择目录"
              @click="openDirPicker"
            >
              选择
            </UButton>
          </div>
        </div>

        <!-- 状态 -->
        <div>
          <label class="block text-color-400 text-sm mb-2" for="form-status"
            >状态</label
          >
          <USelect
            id="form-status"
            v-model="formData.status"
            value-key="value"
            :items="[
              { label: '启用', value: 1 },
              { label: '停用', value: 0 },
            ]"
            class="w-full"
          />
        </div>
      </div>
    </template>

    <!-- 底部操作 -->
    <template #footer>
      <div class="flex items-center justify-end gap-3">
        <UButton color="neutral" variant="ghost" @click="closeForm">
          取消
        </UButton>
        <UButton
          color="primary"
          icon="i-lucide-save"
          :loading="isSavingForm"
          :disabled="isSavingForm"
          @click="saveForm"
        >
          {{ isSavingForm ? "保存中..." : "保存" }}
        </UButton>
      </div>
    </template>
  </UModal>

  <DirPickerModal
    :show="showDirPicker"
    :type="formData.type"
    :account-id="formData.id"
    :cookie="formData.cookie"
    :refresh-token="formData.refreshToken"
    :access-token="formData.accessToken"
    @close="showDirPicker = false"
    @select="handleDirSelect"
  />

  <!-- 扫码登录弹窗 -->
  <UModal
    :open="showQr"
    title="扫码登录"
    :dismissible="true"
    @update:open="
      (v) => {
        if (!v) closeQrLogin();
      }
    "
  >
    <template #body>
      <div class="flex flex-col items-center justify-center py-4 space-y-4">
        <p class="text-sm">
          请使用{{ getPanTypeLabel(formData.type) }}手机 App 扫描二维码登录
        </p>

        <!-- 二维码 / 状态 -->
        <div
          class="w-55 h-55 p-2 rounded-lg border border-muted bg-white flex items-center justify-center overflow-hidden"
        >
          <img
            v-if="
              qrImage &&
              qrStatus !== 'confirmed' &&
              qrStatus !== 'expired' &&
              qrStatus !== 'error'
            "
            :src="qrImage"
            alt="登录二维码"
            class="w-full h-full object-contain"
          />
          <div
            v-else-if="qrLoading"
            class="flex items-center justify-center text-muted"
          >
            <Loader2 class="w-8 h-8 animate-spin" />
          </div>
          <div
            v-else-if="qrStatus === 'confirmed'"
            class="flex flex-col items-center gap-2 text-green-500"
          >
            <span class="i-lucide-check-circle text-5xl" />
            <span class="text-sm">登录成功</span>
          </div>
          <div
            v-else-if="qrStatus === 'expired'"
            class="flex flex-col items-center gap-3 p-4 text-center"
          >
            <span class="i-lucide-clock text-4xl text-muted" />
            <span class="text-sm text-muted">{{
              qrErrorMsg || "二维码已过期"
            }}</span>
          </div>
          <div
            v-else-if="qrStatus === 'error'"
            class="flex flex-col items-center gap-3 p-4 text-center"
          >
            <span class="i-lucide-x-circle text-4xl text-red-500" />
            <span class="text-sm text-red-400">{{
              qrErrorMsg || "登录失败"
            }}</span>
          </div>
          <div v-else class="flex items-center justify-center text-muted">
            <QrCode class="w-10 h-10" />
          </div>
        </div>

        <!-- 状态提示 -->
        <p
          v-if="qrStatus === 'pending' && !qrLoading"
          class="text-xs text-muted"
        >
          等待扫码...
        </p>
        <p v-else-if="qrStatus === 'scanned'" class="text-xs text-blue-400">
          已扫码，请在手机上确认登录
        </p>

        <!-- 过期/失败后重新生成 -->
        <UButton
          v-if="qrStatus === 'expired' || qrStatus === 'error'"
          color="primary"
          icon="i-lucide-refresh-cw"
          @click="openQrLogin"
        >
          重新生成二维码
        </UButton>
      </div>
    </template>
  </UModal>
</template>
