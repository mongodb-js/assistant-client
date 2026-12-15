# MongoDB Assistant client packages

This repository is a read-only mirror that publishes these packages to npm:

| Package                                               | Description                                           |
| ----------------------------------------------------- | ----------------------------------------------------- |
| [`@mongodb-js/assistant-sdk`](packages/assistant-sdk) | Headless client SDK for the MongoDB Assistant.        |
| [`@mongodb-js/assistant-ui`](packages/assistant-ui)   | React UI for the MongoDB Assistant, built on the SDK. |

`@mongodb-js/assistant-protocol` holds the wire types shared with the Assistant server. It's bundled into the SDK and isn't published on its own.

## Read-only

MongoDB develops these packages in an internal repository. Each commit here is a sync from that repository and names the source commit in a `Source-Commit` trailer, so this repository doesn't accept pull requests.

To report a bug or ask for a feature, [open an issue](https://github.com/mongodb-js/assistant-client/issues). To report a security vulnerability, see [SECURITY.md](SECURITY.md).

## Verifying a release

Versions this repository publishes have [npm provenance](https://docs.npmjs.com/generating-provenance-statements) and are tagged here as `<package>@<version>`. Earlier versions were published before this repository existed and have neither. Run `npm audit signatures` in a project that installs the packages to verify them.

## Building

```sh
npm ci
npm run build
npm test
```

## License

See [LICENSE](LICENSE).
