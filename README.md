# @miorin/dsh-plugin-shots

[简体中文](README.zh.md)

DSH plugin screenshot fixture library and single-repo CLI runner built on `@miorin/dsh-web-drive`
and `@miorin/vitrine-shots`, for capturing real, theme-paired, staged feature screenshots
of [DeepSeek Harness](https://github.com/deepseek-ai) plugins in disposable DSH Web profiles.

## Requirements

- Node.js `>=22.18.0` (or `>=24.11.0`)
- `dsh` on `PATH`
- Google Chrome / Chromium (override with `CHROME_BIN`)

## Quick start

Put a `scripts/shots.mts` (or `scripts/shots/index.mts`) file in a plugin repository, then run:

```sh
# Inside a plugin repository (outputs to a temp candidate directory)
pnpm exec dsh-plugin-shots

# Update the plugin's docs/assets/screenshots/ in place after all checks pass
pnpm exec dsh-plugin-shots --write

# Discover and run across multiple repositories with globs
pnpm dlx @miorin/dsh-plugin-shots 'plugins/*/scripts/shots.mts' 'plugins/*/scripts/shots/index.mts'

# List discovered targets without launching Chrome
pnpm dlx @miorin/dsh-plugin-shots --list 'plugins/*/scripts/shots.mts'
```

## Options

| Flag | Description |
| --- | --- |
| `--write` | Copy verified PNGs into each target's `outDir` (default `docs/assets/screenshots`) after all targets succeed. |
| `--list` | List discovered shot scripts without launching DSH or Chrome. |
| `--scene <id>` | Run only the named scene. |
| `--theme <light\|dark>` | Capture a single theme (skips light/dark pair validation). |
| `--locale <zh\|en>` | Capture a single locale (default: all locales declared by each target). |
| `--presentation <stage\|plain>` | Override the default DSH rounded hairline-bordered card frame. |
| `--out <dir>` | Candidate output directory (default `$TMPDIR/dsh-shot-candidates`). |
| `--prebuilt` | Link plugins as-is without running their build script first. |

## Writing `scripts/shots.mts`

The CLI registers module hooks so `import ... from '@miorin/dsh-plugin-shots'`
and `import ... from '@miorin/vitrine-shots'` work for zero-install ad-hoc runs.
Plugins carrying `scripts/shots.mts` (or `scripts/shots/index.mts`) should still declare `@miorin/dsh-plugin-shots`
in `devDependencies` so standalone `tsc` and IDE `tsserver` resolve its types directly
without workspace-level path shims.

### Standard `Pilot` (default)

Default-export a `Pilot` object. `id` and `pluginDir` are inferred automatically from the script path;
Chinese files are named `<scene>-<theme>.png` and English files `<scene>-en-<theme>.png`.
Disposable environments mute installed `@miorin/dsh-session-sounds` across all scenes by default
unless `allowSounds: true` is set on the `Pilot` or passed to `withEnvironment`.

```ts
import { openPackage, q, type Pilot } from '@miorin/dsh-plugin-shots'

const pilot: Pilot = {
  locales: ['zh', 'en'],
  scenes: [{
    id: 'main',
    async capture(page, context) {
      await openPackage(page, '@miorin/dsh-example', context.locale)
      const root = q('[data-plugin-detail="@miorin/dsh-example"]')
      const witness = await page.waitFor(`(${root})?.innerText.trim().split(/\\n/)[0] ?? false`)
      return { finder: root, padding: 14, isolate: true, witness }
    },
  }],
}

export default pilot
```

### Explicit scenes, scripted turns, and full-window helpers

- Set `explicit: true` on a `Scene` (such as a showcase `window` scene) to skip it during default runs and `--write`;
  it runs only when `--scene <id>` is passed, and `--list` appends `*` to its id.
- Pass `model: { modelName, turns }` on a `Pilot` to drive natural-language prompts through scripted tool calls
  without exposing raw `!tool` directives in chat bubbles.
- Use `WINDOW_VIEWPORT` (`1280×720`), `setWindowViewport(page)`, and `windowTarget(witness)`
  for uniform full-window frames (`2560×1440` at `@2x`, `width="800"` in Markdown).

### Custom runner (escape hatch)

For bespoke capture flows, default-export an async function `(ctx: CustomShotContext) => ...`.
Write PNGs into `ctx.outputDir` (and optionally return `{ outDir: 'docs/images' }`
to customize the `--write` destination).

```ts
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CustomShotContext } from '@miorin/dsh-plugin-shots'

export default async function run(ctx: CustomShotContext) {
  // Use ctx.prepare, ctx.withEnvironment, ctx.open, ctx.capture, ctx.stage, ctx.assertPair
  await writeFile(join(ctx.outputDir, 'preview-light.png'), Buffer.alloc(0))
  return { outDir: 'docs/images' }
}
```
