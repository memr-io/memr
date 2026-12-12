# memr app (React Native)

The rewrite of [`../ui`](../ui) in React Native with react-native-web (Expo SDK 58, Expo Router, TanStack Query): one UI for
the self-hosted web app, memr.io and the phone apps. It replaces `ui/` screen by screen; until the cutover memrd serves it at
`/next/` and `ui/` stays the app at `/`.

- `src/app/` screens (Expo Router: each file is an address under `/next/`).
- `src/core/shared.ts` the one doorway to `ui/src`'s DOM-free modules (types, the `Api` client, the host seam). They stay in
  `ui/src` until the cutover, so there is a single copy.
- `src/core/selfhost.ts` the self-hosted host: memrd's same-origin `/api`.

```sh
npm ci
npm run web        # dev server (point it at a memrd with a proxy, or use the e2e stub)
npm run build      # type-check, then export the web app to dist/ (paths under /next/)
npm run test:e2e   # the built app against a stub /api, in headless Chrome
```

Node 24. `metro.config.js` lets Metro read `../ui/src` and its `./x.js` imports of `.ts` files.
