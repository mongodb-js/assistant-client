import { readFileSync, writeFileSync } from "node:fs";

const { name, version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
);

writeFileSync(
  new URL("../src/version.ts", import.meta.url),
  `/** Generated from package.json by \`npm run build\`. */
export const SDK_VERSION = ${JSON.stringify(version)};
export const SDK_PACKAGE_NAME = ${JSON.stringify(name)};
`
);
