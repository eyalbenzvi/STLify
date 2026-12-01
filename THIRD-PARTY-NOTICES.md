# Third-party notices

## occt-import-js / Open CASCADE Technology (STEP import)

STEP files (`.step`, `.stp`) are converted to triangle meshes in the browser by
**occt-import-js 0.0.23** (© Viktor Kovacs, https://github.com/kovacsv/occt-import-js),
which is a WebAssembly build of **Open CASCADE Technology** (© OPEN CASCADE SAS,
https://dev.opencascade.org).

Both are licensed under the **GNU Lesser General Public License, version 2.1**
(Open CASCADE Technology with the additional Open CASCADE exception). The full
licence texts are shipped with the application, next to the library:

- `/occt/license.occt-import-js.txt`
- `/occt/license.occt.txt`

How the library is used, and how to replace it:

- The library is **not** linked or bundled into the application's JavaScript. It
  is served as two separate, unmodified files, `public/occt/occt-import-js.js`
  (97 KB) and `public/occt/occt-import-js.wasm` (7.6 MB, about 3.1 MB when the
  server compresses it), copied from the npm package by
  `scripts/copyOcctAssets.mjs` on every `npm run dev` / `npm run build`.
- The application loads them by URL at run time, inside a dedicated worker
  (`lib/import/stepWorker.ts`), the first time a STEP file is chosen, and calls
  only the library's public function `ReadStepFile`.
- To use a modified or newer build of the library, replace those two files in
  `public/occt/` (or in a deployed copy of the site) with a build that exposes
  the same `occtimportjs()` factory. No rebuild of the application is needed.
- The library's source code is available from the repositories above; the
  exact version used is the one pinned in `package.json`.

The files are downloaded by the browser only when a STEP file is loaded. STL
import does not use them.
