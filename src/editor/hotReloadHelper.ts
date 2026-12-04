// src/editor/hotReloadHelper.ts
// Pure helper — no VS Code imports, fully testable.

const RETRY_COUNT = 3;
const RETRY_DELAY_MS = 800;

/**
 * Calls `reload()` up to RETRY_COUNT times with RETRY_DELAY_MS gaps.
 * On persistent failure calls `toast(message, 'warn')`.
 * On success (any attempt) calls `toast(message, 'info')`.
 */
export async function retryHotReload(
  reload: () => Promise<unknown>,
  toast: (message: string, level: 'info' | 'warn' | 'error') => void
): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= RETRY_COUNT; attempt++) {
    try {
      await reload();
      toast('检测到磁盘文件更新，已无锁热重载最新数据', 'info');
      return;
    } catch (err) {
      lastErr = err;
      if (attempt < RETRY_COUNT) {
        await new Promise<void>(res => setTimeout(res, RETRY_DELAY_MS));
      }
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  toast(`热重载失败（已重试 ${RETRY_COUNT} 次）：${msg}。请手动重新打开文件。`, 'warn');
}
