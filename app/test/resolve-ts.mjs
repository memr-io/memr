// For `npm test`: src/lib writes `./x.js` for x.ts (TypeScript's ESM style). Node runs .ts itself (type stripping), but takes the
// name literally, so a relative .js that is not there is retried as .ts, and app/src's extensionless imports (Metro's style) get
// .ts. Loaded with --import.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context); } catch (e) {
      if (e?.code === "ERR_MODULE_NOT_FOUND" && specifier.startsWith(".") && specifier.endsWith(".js")) return next(specifier.slice(0, -3) + ".ts", context);
      if (e?.code === "ERR_MODULE_NOT_FOUND" && specifier.startsWith(".") && !/\.[a-z]+$/.test(specifier)) return next(specifier + ".ts", context);
      throw e;
    }
  },
});
