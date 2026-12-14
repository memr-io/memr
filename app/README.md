# memr app (React Native)

memr's app, in React Native with react-native-web (Expo SDK 58, Expo Router, TanStack Query): one UI for the self-hosted web
app, memr.io and the phone apps. memrd serves it at `/` (old `/next/` addresses redirect there) and memr.io at `/app/`.

- `src/app/` screens (Expo Router: each file is an address).
- `src/lib/` plain TypeScript with no React: types, the `Api` client, the host seam, list derivation, dates, export and import.
  memr.io's hosted client compiles these too. `src/core/shared.ts` is the app's one doorway to them.
- `src/core/selfhost.ts` the self-hosted host: memrd's same-origin `/api`. `src/core/embedded.ts`: a host page's own client.
- `public/` the installable app's files (manifest, icons, service worker, offline page); `src/core/pwa.ts` links them.
- `public/diagram.html` draws a page's ```mermaid blocks as SVG with the vendored Mermaid (`public/vendor/mermaid`, MIT): in a
  sandboxed frame on the web (`src/ui/Diagram.tsx`), in a web view on a phone (`Diagram.native.tsx`, at the host's `diagramPage`).

```sh
npm ci
npm run web        # dev server (point it at a memrd with a proxy, or use the e2e stub)
npm run build      # type-check, then export the web app to dist/ (paths under /; MEMR_BASE_URL sets another base)
npm run test:e2e   # the built app against a stub /api, in headless Chrome
../db/test.sh        # the Rust tests, then e2e/memrd.test.mjs: the built app (dist) against a real memrd and a throwaway database;
                     # e2e/scenarios.mjs holds the browser scenarios memr.io's service runs too
```

Node 24. `metro.config.js` lets Metro read `src/lib`'s `./x.js` imports of `.ts` files (TypeScript's ESM style, which memr.io's
compiler wants).
