# Changelog

All notable changes to `@miorin/dsh-plugin-shots` will be documented in this file.

## 0.1.7

- Delegate disposable DSH Web profile management, loopback mock LLM, and shared DSH UI interaction fixtures
  to `@miorin/dsh-web-drive@0.1.0` while re-exporting them for compatibility.
- Register `@miorin/dsh-web-drive` in `installSelfHook()` so discovered shot scripts can import it directly.

## 0.1.6 — 2026-12-29

- Add `Scene.explicit` (with `selectScenes` and `*` markers in `--list`) so opt-in showcase scenes run only
  when selected with `--scene <id>` and stay out of default runs and single-package `--write` tarballs.
- Add `PilotModel.turns` (`ScriptedTurn[]`) and `PilotModel.modelName` (preserving unquoted `name: Fixture model`
  via `formatYamlModelName`) for multi-turn scripted replies and tool calls without `!tool` directives in prompts.
- Export `WINDOW_VIEWPORT` (`1280×720`), `setWindowViewport`, and `windowTarget`,
  and pass `locale` on `CustomShotContext` for full-window DSH captures.
- Mute `@miorin/dsh-session-sounds` by default in disposable DSH Web profiles (`SessionFixture.muteSounds`,
  overridable with `muteSounds: false`).

## 0.1.5 — 2026-12-29

- Delegate generic Chrome CDP, viewport and page helpers, stage composition, PNG capture,
  and staging verification to `@miorin/vitrine-shots` (`0.1.0`), re-exporting its public API and registering it
  in the script discovery module hook.
- Export `sessionProjectKey` for encoding disposable session persistence project keys.
- Ignore trailing `<system-reminder>` user-role messages when locating `!tool` directives in the mock LLM server.

## 0.1.4 — 2026-12-28

- Use a phone user agent for mobile screenshots and reject pending CDP commands when Chrome disconnects.

## 0.1.3 — 2026-12-26

- `openPackage` and `openPluginDetail` follow the plugin page of DSH 0.4,
  which lists packages in the native "My plugins" tab and shows the details beside them.
  The fixture text no longer has an `installed` entry.
- `open` applies a `viewport` that omits `mobile`.
  Chrome used to reject the whole override without an error; a rejected viewport now throws.
- The shared `viewport` states the size every desktop screenshot was really taken at: 1440×813 at device scale 1,
  instead of the 1440×900 at scale 2 that never took effect.
- `scale` in a `shot` clip counts PNG pixels per CSS pixel at any device scale, and `clipFor` always returns 2.
  Screenshots from existing scripts keep their size.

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
