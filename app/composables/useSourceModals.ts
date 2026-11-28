import { ref } from "vue";
import { useFunnyLoading } from "~/composables/useFunnyLoading";
import { fetchSourceTree, fetchSourceUrl } from "~/utils/sourceActions";

type ModalTarget =
  | { item: { title?: string; id: string }; type?: "id" }
  | { item: { title?: string; url: string }; type: "url" };

/**
 * 「查看目录」「获取直链」两个弹窗的共享状态与打开逻辑。
 *
 * 每个弹窗各自带序号：用户连点两条时，前一条请求的响应会晚于后一条到达，
 * 不丢弃的话会把旧结果写进新弹窗（标题是 B、直链是 A），并提前结束 B 的加载态。
 */
export function useSourceModals() {
  const showTreeModal = ref(false);
  const treeModalTitle = ref("");
  const treeModalContent = ref("");
  const treeModalLoading = ref(false);
  const treeModalError = ref("");

  const showModal = ref(false);
  const modalTitle = ref("");
  const modalUrl = ref("");
  const modalFetching = ref(false);
  const modalError = ref("");

  const { currentText: funnyText, bindFetching } = useFunnyLoading();
  bindFetching([modalFetching, treeModalLoading]);

  let treeSeq = 0;
  let urlSeq = 0;

  const openTreeModal = async (target: ModalTarget) => {
    const seq = ++treeSeq;
    treeModalTitle.value = target.item.title || "";
    treeModalContent.value = "";
    treeModalError.value = "";
    treeModalLoading.value = true;
    showTreeModal.value = true;

    try {
      const result =
        target.type === "url"
          ? await fetchSourceTree({ url: target.item.url })
          : await fetchSourceTree({ id: target.item.id });
      if (seq !== treeSeq) return;

      if (result.ok) {
        treeModalContent.value = result.data || "（空目录）";
      } else {
        treeModalError.value = result.message || "获取目录失败";
      }
    } finally {
      if (seq === treeSeq) treeModalLoading.value = false;
    }
  };

  const setModalLoading = (title: string) => {
    modalTitle.value = title;
    modalUrl.value = "";
    modalError.value = "";
    modalFetching.value = true;
    showModal.value = true;
  };

  const openModal = async (target: ModalTarget) => {
    const seq = ++urlSeq;
    setModalLoading(target.item.title || "");

    try {
      const result =
        target.type === "url"
          ? await fetchSourceUrl({ url: target.item.url })
          : await fetchSourceUrl({ id: target.item.id });
      if (seq !== urlSeq) return;

      if (result.ok && result.data) {
        modalUrl.value = result.data;
      } else {
        modalError.value = result.message || "获取下载链接失败";
      }
    } finally {
      if (seq === urlSeq) modalFetching.value = false;
    }
  };

  const closeModal = () => {
    modalTitle.value = "";
    modalUrl.value = "";
  };

  return {
    showTreeModal,
    treeModalTitle,
    treeModalContent,
    treeModalLoading,
    treeModalError,
    showModal,
    modalTitle,
    modalUrl,
    modalFetching,
    modalError,
    funnyText,
    openTreeModal,
    openModal,
    closeModal,
  };
}
