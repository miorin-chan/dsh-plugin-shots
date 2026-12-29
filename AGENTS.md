# Agent Guidelines

Package-specific rules for `@miorin/dsh-plugin-shots`, supplementing the enclosing workspace `AGENTS.md`,
`AGENTS.local.md`, and `packages/AGENTS.md`.

## Scope

- `@miorin/dsh-plugin-shots` is a DSH plugin screenshot fixture library and single-repo runner built
  on top of `@miorin/vitrine-shots` (re-exporting its generic headless Chrome CDP driver, DOM isolation,
  vitrine card staging, light/dark witness pairing, and atomic candidate staging primitives).
- Keep the package minimal: discovery works through convention files (`scripts/shots.mts`
  or `scripts/shots/index.mts`) and CLI globs, with no central whitelist, blacklist, or coverage enforcement registry.

## Documentation

- [DESIGN.md](DESIGN.md) is the product design entry point in Chinese.
- [README.md](README.md) and [README.zh.md](README.zh.md) document CLI usage, script conventions,
  and the standard `Pilot` and custom runner APIs.
- [CHANGELOG.md](CHANGELOG.md) records changes by version.

## Development & checks

- Install dependencies: `pnpm install --frozen-lockfile --ignore-scripts`
- Full check: `npm run check` (`build`, `typecheck`, `test:unit`, and `build.mts --check`).
