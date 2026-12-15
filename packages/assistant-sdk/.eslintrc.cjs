const baseConfig = require("../../.eslintrc.cjs");
const {
  NO_SERVER_DYNAMIC_IMPORTS_RULE,
  NO_SERVER_IMPORTS_RULE,
} = require("../../eslint-no-server-imports-in-ai-assistant.cjs");

module.exports = {
  ...baseConfig,
  env: { browser: true, es2020: true },
  rules: {
    ...baseConfig.rules,
    "no-constant-condition": ["error", { checkLoops: false }],
    "no-restricted-imports": NO_SERVER_IMPORTS_RULE,
    "no-restricted-syntax": NO_SERVER_DYNAMIC_IMPORTS_RULE,
  },
  overrides: [
    ...baseConfig.overrides,
    { files: ["*.test.ts", "src/testing/**/*.ts"], env: { node: true } },
  ],
};
