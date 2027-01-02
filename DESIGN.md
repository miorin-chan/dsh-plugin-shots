# dsh-plugin-shots 设计

本文记录 `@miorin/dsh-plugin-shots` 的定位、边界与可观察的成功标准。

## 动机

DeepSeek Harness 插件展示图应来自真实运行的 DSH Web 界面，并同时覆盖浅色与深色主题及对应界面语言。
此前截图脚本集中存放在私有工作区中，与各独立插件仓库割裂：外部协作者无法在单个插件仓库内独立重拍，
工作区侧也不得不额外维护集中式的脚本清单与校验规则。

将截图框架与夹具抽离为公开的 DSH 截图夹具库与单仓运行器 `@miorin/dsh-plugin-shots` 后，
底层通用 Web 截图、DOM 背景隔离、圆角展柜卡片合成（`StageComposer`）、
明暗同源校验（`assertPair`）及 `.pending-*` 暂存原子发布原语进一步沉淀在零依赖共享库 `@miorin/vitrine-shots` 中；
本包在此之上复用并重导出 `@miorin/dsh-web-drive` 的一次性 `DSH_HOME`、回环模拟模型与 DSH 界面夹具，
专注 `Pilot` 默认编排、全窗口/预设/活动中心截图夹具与单仓运行器，并重导出 `@miorin/vitrine-shots`。
每个插件仓库把自己的截图脚本放在约定的 `scripts/shots.mts`（或 `scripts/shots/index.mts`），既可在单仓内独立执行，
也可由多仓工作区通过一条 glob 模式自动发现并批量重拍，不需要维护白名单、黑名单或覆盖率门禁。

## 定位与边界

| 提供 | 不提供 |
| --- | --- |
| 一次性隔离 `DSH_HOME`、内置回环模拟模型、DSH 界面选择器与会话夹具 | 修改 DSH 本体、触碰真实 `~/.dsh` 或伪造插件 DOM |
| 复用并重导出 `@miorin/vitrine-shots` 的 headless Chrome CDP 驱动、背景隔离、圆角细描边卡片合成与明暗同源校验 | 在本包内重复维护与宿主无关的 CDP、卡片合成或暂存实现 |
| 两种脚本形态：标准声明式 `Pilot` 对象与自定义函数 `run(ctx)` 逃生口 | 强制所有插件采用单一僵化拍摄流程 |
| 显式场景隔离（`Scene.explicit`）、自然对话预设工具轮次（`PilotModel.turns` / `modelName`）与 `1280×720` 全窗口辅助函数（`WINDOW_VIEWPORT` / `setWindowViewport` / `windowTarget`） | 默认运行自动产出全景图并污染单仓截图目录或 npm 包 |
| 约定文件与 glob 发现、默认原子落盘至候选目录，以及 `--write` 原地回写各插件截图目录 | 自动解析或正则改写各仓库 README Markdown |

## 约定与用法边界

- 插件仓库存在 `scripts/shots.mts`（或 `scripts/shots/index.mts`）即归本工具管辖；不存在则跳过。
- CLI 加载插件脚本时自动注册 `@miorin/dsh-plugin-shots` 与 `@miorin/vitrine-shots` 模块解析钩子，
  支持零安装临时运行；带有 `scripts/shots.mts`（或 `scripts/shots/index.mts`）的插件仓库应在 `devDependencies` 中
  显式声明 `@miorin/dsh-plugin-shots`，让单仓独立 `tsc` 与 IDE `tsserver` 无需工作区路径垫片即可直接解析类型。
- 默认先输出到临时目录的 `.pending-*` 阶段目录，全部场景与明暗配对校验通过后才原子发布或由 `--write` 写回，
  失败不留下半套图或脏工作区。
- 一次性 Web 环境默认将已安装的 `@miorin/dsh-session-sounds` 全部场景静音，避免自动化运行在宿主机播放提示音；
  需要验证播放时设置 `allowSounds: true` 绕过。
- 标记 `explicit: true` 的场景（如面向总项目主页的 `window` 全窗口全景图）默认在常规运行与 `--write` 中跳过，
  仅在显式传入 `--scene <id>` 时执行；`--list` 会为其追加 `*` 后缀提示。

## 成功标准

| 场景 | 可观察结果 |
| --- | --- |
| 单仓自包含重拍 | 在任意包含 `scripts/shots.mts` 的插件仓库根目录执行 `dsh-plugin-shots`（或加 `--write`），无需依赖私有工作区即可产出明暗配对截图。 |
| 多仓 glob 自动发现 | 在多仓工作区传入 `plugins/*/scripts/shots.mts` 与 `plugins/*/scripts/shots/index.mts` 即可自动发现全部带约定脚本的插件并执行或 `--list` 列出。 |
| 双模式自由度 | 默认导出 `Pilot` 对象自动走明暗双拍与舞台流程；默认导出 `run(ctx)` 函数可直接调用底层原语并同样接入候选目录与 `--write` 落盘。 |
| 安全原地更新 | `--write` 仅在全部目标通过校验后写入各插件目标目录，并输出物理像素尺寸与推荐显示宽度（`0.4×`，上限 `800px`）；中途失败时不改动任何插件文件。 |
| 零第三方运行时依赖 | 除通用共享库 `@miorin/vitrine-shots` 外，仅依赖 Node.js 22.18+ 内置模块、PATH 上的 `dsh` 与本机 Chrome，不引入第三方 npm 运行时依赖。 |
