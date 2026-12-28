// One visible inbox read at a time. Only explicit refreshes (e.g. after sending)
// may supersede an in-flight request. Never attach this signal to a write.
export function pollInbox(
  load: (signal: AbortSignal) => Promise<void>,
  interval: number,
  page: EventTarget & { readonly hidden: boolean } = document,
) {
  let active: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  async function refresh() {
    if (stopped || page.hidden) return;
    clearTimeout(timer);
    active?.abort();
    const request = new AbortController();
    active = request;
    const timeout = setTimeout(() => request.abort(), 30_000);
    try {
      await load(request.signal);
    } finally {
      clearTimeout(timeout);
      if (!stopped && active === request) {
        active = undefined;
        if (!page.hidden) timer = setTimeout(wake, interval);
      }
    }
  }

  function wake() {
    clearTimeout(timer);
    if (!page.hidden && !active) void refresh();
  }

  page.addEventListener('visibilitychange', wake);
  wake();
  return {
    refresh,
    stop() {
      stopped = true;
      page.removeEventListener('visibilitychange', wake);
      clearTimeout(timer);
      active?.abort();
    },
  };
}
