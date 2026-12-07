// The self-hosted app: the whole UI against memrd's same-origin /api. A hosted deployment has its own entry (its data client and
// extensions) and imports everything else from this package; see host.ts.
import { createApi } from "./api.js";
import { about } from "./about.js";
import { configureHost, type Capabilities } from "./host.js";
import { applyName, displayName } from "./install-name.js";
import { startApp } from "./main.js";

// What this install offers comes from the service (GET /api/config), not from the build.
const caps: Capabilities = await fetch("/api/config").then((r) => r.json()).catch(() => ({ mode: "selfhost" }));

configureHost({
  api: createApi(),
  caps,
  ext: {
    /** The header's Sign out: end the browser session and go back to the sign-in page. */
    async signOut() {
      await fetch("/logout", { method: "POST" }).catch(() => {});
      location.assign("/login");
    },
  },
});

// The install's own name (or "memr") as the title, in the header and on the browser tab.
applyName(document, displayName(caps));

// The version beside the name in the header, so it is always clear which build is open.
void about().then(({ version }) => {
  const h1 = document.querySelector("header.bar h1");
  if (!version || !h1) return;
  const v = document.createElement("span");
  v.className = "app-version"; v.textContent = `v${version}`; v.title = "memr self-hosted version (Settings → About)";
  h1.after(v);
});

startApp();
