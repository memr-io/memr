# memr app (React Native)

The rewrite of [`../ui`](../ui) in React Native with react-native-web (Expo SDK 58, Expo Router, TanStack Query): one UI for
the self-hosted web app, memr.io and the phone apps. memrd serves it at `/` (old `/next/` addresses redirect there) and memr.io at
`/app/`. `ui/` keeps only its DOM-free modules in use here, plus the old app that memr.io still serves for its account pages.

- `src/app/` screens (Expo Router: each file is an address).
- `src/core/shared.ts` the one doorway to `ui/src`'s DOM-free modules (types, the `Api` client, the host seam). They stay in
  `ui/src` until the cutover, so there is a single copy.
- `src/core/selfhost.ts` the self-hosted host: memrd's same-origin `/api`. `src/core/embedded.ts`: a host page's own client.
- `public/` the installable app's files (manifest, icons, service worker, offline page); `src/core/pwa.ts` links them.

```sh
npm ci
npm run web        # dev server (point it at a memrd with a proxy, or use the e2e stub)
npm run build      # type-check, then export the web app to dist/ (paths under /; MEMR_BASE_URL sets another base)
npm run test:e2e   # the built app against a stub /api, in headless Chrome
../db/test.sh        # the Rust tests, then e2e/memrd.test.mjs: the built app (dist) against a real memrd and a throwaway database;
                     # e2e/scenarios.mjs holds the browser scenarios memr.io's service runs too
```

Node 24. `metro.config.js` lets Metro read `../ui/src` and its `./x.js` imports of `.ts` files.
