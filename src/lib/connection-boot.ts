/** Max wait for initial auth/session/menu boot before showing a retry UI. */
export const CONNECTION_BOOT_TIMEOUT_MS = 12_000;

/** User-facing copy — no hosts, tokens, or internal details. */
export const CONNECTION_BOOT_MESSAGE =
  "Не удалось установить соединение. Проверьте интернет и нажмите «Повторить».";

/**
 * Tracks one boot attempt at a time: 12s timer, generation id for ignoring stale results.
 * Browser Supabase clients also abort hung auth/REST via `createSupabaseFetch` (same budget).
 * Callers must still ignore late responses via isCurrent() after retry/dispose.
 */
export function createConnectionBootWatch(
  onTimeout: () => void,
  timeoutMs = CONNECTION_BOOT_TIMEOUT_MS,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;

  const schedule = (id: number) => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      if (id !== attempt) return;
      timer = undefined;
      onTimeout();
    }, timeoutMs);
  };

  return {
    /** Start a new logical attempt; invalidates previous in-flight work. */
    beginAttempt() {
      attempt += 1;
      schedule(attempt);
      return attempt;
    },
    /** Reset the 12s window without changing attempt id (e.g. checking → checkingBusiness). */
    kick(id: number) {
      if (id !== attempt) return;
      schedule(id);
    },
    disarm() {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
    isCurrent(id: number) {
      return id === attempt;
    },
    /** Unmount / tear-down: drop timer and invalidate in-flight callbacks. */
    dispose() {
      attempt += 1;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
  };
}
