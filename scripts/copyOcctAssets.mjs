/**
 * Copy the STEP converter into public/occt/.
 *
 * STEP files are converted in the browser by OpenCascade, through the
 * `occt-import-js` package (LGPL-2.1). Its loader script and its WASM binary
 * are served as two separate files from our own origin and are never bundled
 * into the application's JavaScript: the worker fetches them by URL the first
 * time a STEP file is chosen (lib/import/stepWorker.ts). That keeps the
 * library replaceable, as its licence requires: put another build of the two
 * files in public/occt/ and the app uses it. The licence texts travel with
 * them.
 *
 * public/occt/ is gitignored: it is a build product, copied from the
 * installed package on every dev/build so the files cannot drift from the
 * version in package.json.
 */

import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "node_modules", "occt-import-js", "dist");
const target = join(root, "public", "occt");

const wanted = ["occt-import-js.js", "occt-import-js.wasm", "license.occt-import-js.txt", "license.occt.txt"];
const missing = wanted.filter((name) => !existsSync(join(source, name)));
if (missing.length > 0) {
  console.error("copyOcctAssets: missing in", source, "-", missing.join(", "));
  process.exit(1);
}
mkdirSync(target, { recursive: true });
let bytes = 0;
for (const name of wanted) {
  copyFileSync(join(source, name), join(target, name));
  bytes += statSync(join(target, name)).size;
}
console.log(`copyOcctAssets: copied ${wanted.length} files (${(bytes / 1e6).toFixed(1)} MB) to public/occt/`);
