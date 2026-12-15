const baseConfig = require("../../.eslintrc.cjs");
const {
  NO_SERVER_DYNAMIC_IMPORTS_RULE,
  NO_SERVER_IMPORTS_RULE,
} = require("../../eslint-no-server-imports-in-ai-assistant.cjs");

module.exports = {
  ...baseConfig,
  rules: {
    ...baseConfig.rules,
    "no-restricted-imports": NO_SERVER_IMPORTS_RULE,
    "no-restricted-syntax": NO_SERVER_DYNAMIC_IMPORTS_RULE,
  },
  env: { browser: true, es2020: true },
  extends: [...baseConfig.extends, "plugin:react-hooks/recommended"],
};
