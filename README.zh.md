# @miorin/dsh-plugin-shots

[English](README.md)

面向 DeepSeek Harness 插件的截图夹具库与单仓运行器（一次性 `DSH_HOME`、
回环模拟模型与 DSH 界面夹具委托给 `@miorin/dsh-web-drive`，底层通用 CDP 驱动、背景隔离、展柜卡片合成、
同源配对校验与原子暂存复用并重导出 `@miorin/vitrine-shots`）：在一次性隔离的 DSH Web 环境中运行真实插件，
重拍明暗配对、默认带圆角细描边卡片外框的功能截图。

## 前置要求

- Node.js `>=22.18.0`（或 `>=24.11.0`）
- PATH 上可用的 `dsh`
- Google Chrome / Chromium（可用 `CHROME_BIN` 指定）

## 快速开始

在插件仓库内放一份 `scripts/shots.mts`（或 `scripts/shots/index.mts`），即可直接运行：

```sh
# 在单个插件仓库内运行（输出到临时候选目录）
pnpm exec dsh-plugin-shots

# 全部校验通过后原地写回该插件的 docs/assets/screenshots/
pnpm exec dsh-plugin-shots --write

# 在多仓工作区用 glob 自动发现并批量运行
pnpm dlx @miorin/dsh-plugin-shots 'plugins/*/scripts/shots.mts' 'plugins/*/scripts/shots/index.mts'

# 只列出发现到的脚本，不启动 Chrome
pnpm dlx @miorin/dsh-plugin-shots --list 'plugins/*/scripts/shots.mts'
```

## 常用参数

| 参数 | 说明 |
| --- | --- |
| `--write` | 全部目标通过校验后，把 PNG 原地写回各插件的 `outDir`（默认 `docs/assets/screenshots`）。 |
| `--list` | 列出发现到的截图脚本，不启动 DSH 或 Chrome。 |
| `--scene <id>` | 只运行指定场景。 |
| `--theme <light\|dark>` | 只拍单个主题（跳过明暗配对校验）。 |
| `--locale <zh\|en>` | 只拍单个语言（默认跑每个目标声明的全部语言）。 |
| `--presentation <stage\|plain>` | 覆盖默认的 DSH 圆角细描边卡片样式。 |
| `--out <dir>` | 指定候选目录（默认 `$TMPDIR/dsh-shot-candidates`）。 |
| `--prebuilt` | 跳过插件构建，直接链接现有产物。 |

## 编写 `scripts/shots.mts`

CLI 加载脚本时会自动解析 `@miorin/dsh-plugin-shots` 与 `@miorin/vitrine-shots`，支持零安装临时运行；
带有 `scripts/shots.mts`（或 `scripts/shots/index.mts`）的插件仓库应在 `devDependencies` 中显式声明
`@miorin/dsh-plugin-shots`，让单仓独立 `tsc` 与 IDE `tsserver` 无需工作区路径垫片即可直接解析类型。

### 标准 `Pilot`（默认）

默认导出 `Pilot` 对象即可，`id` 与 `pluginDir` 自动按脚本位置推断；中文图命名为 `<scene>-<theme>.png`，
英文图命名为 `<scene>-en-<theme>.png`：一次性环境默认将已安装的 `@miorin/dsh-session-sounds` 全部场景静音，
如需验证宿主机播放，在 `Pilot`（或传给 `withEnvironment` 的配置）中设置 `allowSounds: true`。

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

### 显式场景、预设工具轮次与全窗口辅助函数

- 在 `Scene` 上标记 `explicit: true`（例如仅供总项目首页使用的 `window` 全景场景）后，
  默认运行与 `--write` 会跳过它；只有显式传入 `--scene <id>` 才会执行，`--list` 也会在其场景名后附加 `*` 提示。
- 在 `Pilot.model` 中设置 `modelName` 与 `turns`（`ScriptedTurn[]`），可用自然语言提示触发预设工具调用，
  避免在全窗口对话气泡中露出 `!tool` 指令。
- 使用 `WINDOW_VIEWPORT`（`1280×720`）、
  `setWindowViewport(page)` 与 `windowTarget(witness)` 输出统一尺寸的全窗口截图（`@2x` 为 `2560×1440`，
  Markdown 中统一 `width="800"`）。

### 自定义函数（逃生口）

需要特殊拍摄流程时，直接默认导出一个异步函数 `(ctx: CustomShotContext) => ...`：向 `ctx.outputDir` 写入 PNG，
可选返回 `{ outDir: 'docs/images' }` 指定 `--write` 的目标目录。
更多设计边界见 [DESIGN.md](DESIGN.md)。
