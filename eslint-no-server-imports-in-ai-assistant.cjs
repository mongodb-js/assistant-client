const SERVER_ONLY_PACKAGES = [
  "mongodb-chatbot-server",
  "chatbot-server-mongodb-public",
  "mongodb-rag-core",
];

const NO_SERVER_IMPORTS_MESSAGE = 
  "Public assistant packages must not import server code.";

const SERVER_ONLY_IMPORT_SOURCE_RE = `^(${SERVER_ONLY_PACKAGES.join("|")})(\\u002F.*)?$`;

const NO_SERVER_DYNAMIC_IMPORTS_RULE = [
  "error",
  {
    selector: `ImportExpression[source.value=/${SERVER_ONLY_IMPORT_SOURCE_RE}/]`,
    message: NO_SERVER_IMPORTS_MESSAGE,
  },
  {
    selector: `TSImportEqualsDeclaration[moduleReference.expression.value=/${SERVER_ONLY_IMPORT_SOURCE_RE}/]`,
    message: NO_SERVER_IMPORTS_MESSAGE,
  },
];

const NO_SERVER_IMPORTS_RULE = [
  "error",
  {
    paths: SERVER_ONLY_PACKAGES.map((name) => ({
      name,
      message: NO_SERVER_IMPORTS_MESSAGE,
    })),
    patterns: [
      {
        group: SERVER_ONLY_PACKAGES.map((name) => `${name}/*`),
        message: NO_SERVER_IMPORTS_MESSAGE,
      },
    ],
  },
];

module.exports = { NO_SERVER_IMPORTS_RULE, NO_SERVER_DYNAMIC_IMPORTS_RULE };
