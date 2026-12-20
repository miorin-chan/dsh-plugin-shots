# AGENTS.local

Project rules for `@miorin/dsh-plugin-shots`.
This file supplements [AGENTS.md](AGENTS.md); read that file first.
Where the two conflict, this file wins.

## Scope

- `@miorin/dsh-plugin-shots` is a zero-runtime-dependency CLI and TypeScript library for capturing real,
  theme-paired, staged feature screenshots of DeepSeek Harness plugins.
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
- Keep `AGENTS.md` byte-for-byte identical to the shared workspace template.
