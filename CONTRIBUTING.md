# Contributing to Mailshade

This repository is a public source snapshot of the released Chrome extension. Its default branch contains the distribution source, keyed to the version described in [README.md](README.md). The official released source archives and checksums remain at [mailshade.org/source](https://mailshade.org/source/).

## Build and test locally

Use GitHub's **Code** menu to clone this repository or obtain the release source archive. From the repository root:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm build
corepack pnpm test
corepack pnpm compile
```

To inspect the build, open Chrome's extensions page, enable Developer mode and load the unpacked directory `.output/chrome-mv3/`.

## Feedback and source contributions

For a reproducible defect or a proposed source fix, include the extension version, browser, webmail service (if applicable), steps and expected behavior. Use synthetic example messages and remove all personal information before sharing logs. Contact [Mailshade support](https://mailshade.org/support/) for product feedback or questions about contributing. Security reports should go privately to security@mailshade.org.

## Source conventions

- Follow the existing TypeScript, Prettier and ESLint configuration. Localized UI strings use the existing translation mechanism.
- Keep automated tests with the affected code under `src/` or `tests/`. Run `pnpm test` and `pnpm compile` before sharing a change.
- For webmail integrations and tracker rules, document behavior and data provenance. The source includes [integration notes](docs/05-api-integrations.md) and [design conventions](docs/03-design-system.md).
- Never include credentials, personal content or real user messages in contributions or reports.

Contributions are licensed under AGPL-3.0-or-later ([LICENSE](LICENSE)). For general questions, use [Mailshade support](https://mailshade.org/support/). Report security vulnerabilities privately to security@mailshade.org.
