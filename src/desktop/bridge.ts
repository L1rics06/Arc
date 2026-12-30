const token = (document.currentScript as HTMLScriptElement).nonce;

/** 保持 WebView 沙箱，只向当前窗口的事件通道提交本窗口操作。 */
export function send(action: string, value?: unknown, conversation?: number) {
  window.__electrobunEventBridge.postMessage(
    JSON.stringify({
      id: "webviewEvent",
      type: "message",
      payload: {
        id: window.__electrobunWebviewId,
        eventName: "host-message",
        detail: JSON.stringify({ token, action, value, conversation }),
      },
    }),
  );
}
