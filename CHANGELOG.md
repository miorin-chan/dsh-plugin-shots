# Changelog

All notable changes to `@miorin/dsh-plugin-shots` will be documented in this file.

## 0.1.2 — 2026-12-22

- Use a clean rounded hairline card frame as the default screenshot stage and align stage corner radius
  to tight rounded elements.

- Add English text to the demo presets, inert demo plugin, plugin detail, rename, and new-session helpers.
  `demoPresetFor(locale)`, `baselinePresetFor(locale)`,
  and `pluginsButtonFor(locale)` replace the Chinese-only constants,
  and `newSessionButton(locale)` finds the New Session button in either language.
- `model` in a pilot may be a function of the scene context, so mock replies can follow the interface language.
- `clickControl` waits for a control to stop moving before it clicks.

## 0.1.1 — 2026-12-20

- Resolve symlinks in the CLI entry guard so `npx @miorin/dsh-plugin-shots`
  and `node_modules/.bin/dsh-plugin-shots` execute reliably.
- Normalize `bin` path in `package.json` to `dist/cli.js`.

## 0.1.0 — 2026-12-20

- Initial standalone release extracted from the workspace screenshot runner.
- Self-contained disposable DSH Web runner, in-process mock LLM server, headless Chrome CDP driver,
  DSH stage composer, and shared DSH UI fixtures with zero runtime dependencies.
- Convention-based discovery (`scripts/shots.mts` / `scripts/shots/index.mts`) and glob target matching
  via Node's built-in `fs.glob`, with automatic `@miorin/dsh-plugin-shots` module resolution
  for dynamically loaded plugin scripts.
- Supports standard `Pilot` default exports, custom `run(ctx)` function escape hatches,
  `--list`, and atomic `--write` in-place screenshot updates.
