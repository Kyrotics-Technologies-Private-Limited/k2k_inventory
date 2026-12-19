// Print the original PDF bytes using the browser's native PDF viewer.
export async function printPdf(blob: Blob, title: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const url = URL.createObjectURL(blob);
  const frame = document.createElement("iframe");
  frame.title = title;
  frame.style.cssText = "position:fixed;left:-9999px;width:1px;height:1px;border:0";
  await new Promise<void>((resolve, reject) => {
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", fail);
      frame.remove();
      URL.revokeObjectURL(url);
    };
    const fail = () => {
      cleanup();
      reject(new Error("Unable to open PDF for printing"));
    };
    let timer = window.setTimeout(fail, 30000);
    signal?.addEventListener("abort", fail, { once: true });
    frame.onerror = fail;
    frame.onload = () => {
      if (cleaned) return;
      const viewer = frame.contentWindow;
      if (!viewer) return fail();
      window.clearTimeout(timer);
      // Some native PDF viewers do not dispatch afterprint.
      timer = window.setTimeout(cleanup, 120000);
      try {
        viewer.addEventListener("afterprint", cleanup, { once: true });
        viewer.focus();
        viewer.print();
        resolve();
      } catch {
        fail();
      }
    };
    frame.src = url;
    document.body.appendChild(frame);
  });
}
