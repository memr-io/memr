// Installable web app: register the service worker (public/sw.js) that serves the offline page. Only in a secure context (https or
// localhost), where browsers allow workers, and after load so it never competes with the app's own first requests.
export function registerServiceWorker(win: Window = window): void {
  const nav = win.navigator;
  if (!win.isSecureContext || !("serviceWorker" in nav)) return;
  const register = () => void nav.serviceWorker.register("sw.js").catch(() => { /* the app works without it */ });
  if (win.document.readyState === "complete") register();
  else win.addEventListener("load", register, { once: true });
}
