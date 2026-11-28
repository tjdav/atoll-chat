/**
 * Android inline reply bridge.
 *
 * Capacitor delivers the native REPLY_FROM_NOTIFICATION intent into the webview as a custom event.
 * The handler is registered with an AbortSignal so it is cleaned up with the component lifecycle.
 */
export function registerInlineReplyHandler(callback, signal) {
  const onReply = (event) => {
    const detail = event.detail ?? {}
    const text = typeof detail === 'string' ? detail : detail.text
    if (typeof text === 'string' && text.length > 0) callback(text)
  }

  const onMessage = (event) => {
    if (event.data?.type === 'REPLY_FROM_NOTIFICATION') {
      callback(String(event.data.text ?? ''))
    }
  }

  window.addEventListener('REPLY_FROM_NOTIFICATION', onReply, { signal })
  window.addEventListener('message', onMessage, { signal })
}
