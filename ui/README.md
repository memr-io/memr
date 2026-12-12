# memr UI

The browser app: a to-do and project tracker with a life timeline and graph, notes, recent changes and settings. TypeScript, bundled with
esbuild, no framework. It is a library: the app never decides where its data lives or who the person is. A **host** hands it:

- a data client (`Api`, `src/api.ts`): everything the app reads and writes;
- capabilities (`Capabilities`, `src/host.ts`): what this deployment offers (pictures, undo, how the Timeline switch behaves, ...);
- optional extensions (`Extensions`): extra Settings tabs, a live-update source, a hook that runs once the first page is up.

Nothing is decided at build time. `src/entry.ts` is the self-hosted host: it uses `createApi()` (memrd's same-origin `/api`) and reads the
capabilities from `GET /api/config`. A hosted deployment writes its own entry and reuses everything else:

```ts
import { configureHost, startApp } from "@memr/ui";
configureHost({ api: myClient, caps: { mode: "cloud", ... }, ext: { settingsTabs: [...], watch: myLiveUpdates } });
startApp();
```

`build-lib.mjs` bundles any such entry into a directory (`app.js`, `app.css`, `index.html`, assets). The page (`src/index.html`) has named slots
(`<!--slot:head-->`, `header`, `more`, `dialogs`) a host fills with its own markup. `@memr/ui` resolves to `src/lib.ts`.

```bash
npm ci
npm run build        # type-check, then bundle the self-hosted app into dist/ (memrd serves it)
npm run watch
npm test             # unit tests
npm run test:e2e     # browser tests (Chrome through playwright-core; set CHROME_PATH to use another binary), against a fixture-backed client
../db/test.sh        # Rust tests, then ../app/e2e/memrd.test.mjs: the new app against a real memrd and a fresh database
                     # (MEMR_DB_CONTAINER=name MEMR_DB_PORT=port to run beside another copy)
```

`harness/` holds the fixture-backed client the browser tests use (latency, hung and failing requests, a fake live update) and a graph renderer for
screenshots (`node harness/run.mjs fixture.json out.png`).
