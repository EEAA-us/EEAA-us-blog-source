import { onBeforeUnmount, onMounted, shallowRef } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate } from "vue-router";
import { useUserStoreHook } from "@/store/modules/user";
import { message } from "@/utils/message";

export function usePostDraft<
  T extends { title: string; content: string; tags: string[] }
>(postId: number, read: () => T, busy: () => boolean) {
  // Capture the owner before an expired session clears the user store.
  const owner = useUserStoreHook().username;
  const key = `blog:post-draft:${encodeURIComponent(owner)}:${postId}`;
  const pending = shallowRef<T | null>(null);
  let original: T | null = null;
  let storedHere = false;

  function begin(initial: T) {
    original = initial;
    if (!owner) return;
    try {
      const raw = sessionStorage.getItem(key);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (
        typeof data?.title === "string" &&
        typeof data.content === "string" &&
        Array.isArray(data.tags)
      )
        pending.value = data;
    } catch {
      message("无法读取本标签页的草稿，请保留正文副本", { type: "warning" });
    }
  }

  function discard() {
    pending.value = null;
    storedHere = false;
    try {
      sessionStorage.removeItem(key);
    } catch {
      message("本标签页的草稿未能清除", { type: "warning" });
    }
  }

  function checkpoint() {
    if (!original || pending.value) return;
    const value = JSON.stringify(read());
    if (value === JSON.stringify(original)) {
      if (storedHere) discard();
      return;
    }
    try {
      if (!owner) return false;
      sessionStorage.setItem(key, value);
      storedHere = true;
      return true;
    } catch {
      return false;
    }
  }

  function leave(to: { path: string }) {
    if (to.path === "/login") {
      if (checkpoint() === false)
        message("草稿暂存失败，请保留正文副本", { type: "error" });
      return;
    }
    if (original && busy()) {
      message("请等待保存或图片上传完成", { type: "warning" });
      return false;
    }
    const stored = checkpoint();
    if (stored === undefined) return;
    if (!stored) {
      message("草稿暂存失败，请先保存文章或复制正文", { type: "error" });
      return false;
    }
    return window.confirm("文章尚未保存，已在此标签页暂存。确定离开编辑页吗？");
  }

  function beforeUnload(event: BeforeUnloadEvent) {
    if (checkpoint() !== undefined || busy()) {
      event.preventDefault();
      event.returnValue = true;
    }
  }
  onBeforeRouteLeave(leave);
  onBeforeRouteUpdate(leave);
  onMounted(() => window.addEventListener("beforeunload", beforeUnload));
  onBeforeUnmount(() =>
    window.removeEventListener("beforeunload", beforeUnload)
  );

  return {
    pending,
    begin,
    checkpoint,
    discard,
    original: () => original,
    take() {
      const value = pending.value;
      pending.value = null;
      storedHere = true;
      return value;
    },
    saved() {
      original = null;
      discard();
    }
  };
}
