# Better Learning Studio 开发版

本项目基于 DSH v0.2.1-rc.2，运行形态为 Windows Electron 桌面应用。课程生成由 `better-learning` Agent 预设调用应用内置的 `course_workflow` 工具执行，脚本、模板和运行规范随应用提供；视觉成员通过 DSH 内部子代理运行，继承主代理选择的模型、推理配置和输出上限。

## 启动与 API 设置

在仓库目录运行 `powershell -NoProfile -ExecutionPolicy Bypass -File .\start-studio.ps1`。首次运行需要构建；后续可加 `-SkipBuild`。应用数据独立保存在 `%APPDATA%\BetterLearningStudio-DSH\dsh`，课程文件位于所选工作区。

在“设置 → 模型”中选择内置服务商，或通过“添加模型提供商 → 自定义模型 API”填写兼容 OpenAI / Anthropic 的 API 地址、协议、模型 ID 和密钥。把该模型的输入类型设为“文本＋图片”，并在输入框选择它。密钥由 DSH 凭据存储管理，设置页不会回显。账号页仅显示尚未开放的占位内容。

建议每个工作区对应一门课程。在空工作区的新会话中说明学习目标并添加 PDF、PPTX、DOCX 或资料文件夹；支持拖入、加号选择、发送前移除。Agent 汇总目标、资料范围与基础后在聊天中请用户一次确认。课程可位于工作区根目录或唯一子目录，右侧状态条会识别其进度；若同一工作区下有多门课程，状态条提示分别打开，以免把某门课的状态误归给另一门。建立另一门课程时选择新的工作区，以免覆盖。

视觉探针必须以当前模型真实识图且由内部子代理写回结果；失败时暂停。原生课程通过 `_工作区/内置工作流.json`、阶段凭证和脚本校验恢复，重启后未完成的阶段需要显式恢复；没有原生游标的旧课程继续使用 `_工作区/生成进度.json` 展示进度。右侧文件区显示课程文件及小进度条，会话统计显示模型实际报告的 token 用量。PPTX、DOCX 的完整页面渲染使用随应用携带的 LibreOffice Kit，PDF 使用随附的 pypdfium2。

## Windows 独立安装包

用下列命令构建 Windows x64 安装包。

```powershell
pnpm --dir apps/desktop run package win-x64 --standalone --build-version auto
```

产物位于 `apps/desktop/.desktop-build/targets/win-x64/unsigned-artifacts`。双击 EXE 按当前用户安装。安装器用相同的应用标识定位此前安装的位置并覆盖升级。

独立包使用标准 NSIS 安装界面和 `com.betterlearningstudio.desktop` 应用标识。本地生成的 EXE 未签名，升级时运行新版安装包。课程和会话数据位于安装目录之外。

## 后续阅读与 Obsidian 接口

课程包以普通文件夹保存，核心内容是 Markdown，采用稳定的相对链接和 Obsidian wikilink。`开始学习.md` 是阅读入口；`_工作区/` 保存可校验的进度、资料索引和覆盖台账。生成过程通过应用内置工作流、文件读写与 DSH Agent 工具运行；右侧预览通过 DSH 的文件地址和 tab 类型注册。因此后续可把 Obsidian vault 当成另一个课程目录来源，并以独立 tab / 插件增加阅读进度、标注和同步，而不用改变课程生成脚本或重写现有课程包。

当前开发版尚无 Obsidian 连接与账号功能。桌面底部的 token 计数包含缓存复用，用量和计费以服务商账单为准。DSH 升级来源、保留范围和本轮验证结果见[升级交接记录](WORKFLOW_MIGRATION_HANDOFF.md#2026-10-22-dsh-底层升级)。

## 图标资源

原始图标是 `apps/desktop/resources/icon-windows.svg`。修改后运行 `pnpm --filter @deepseek-ai/dsh-desktop run render:studio-assets` 生成应用与安装器 PNG，再运行 `pnpm --filter @deepseek-ai/dsh-desktop run render:tray-icon` 生成 Windows 多尺寸托盘 ICO。桌面侧栏使用 `packages/client/ui-brand-official/src/client/Brand.tsx` 的同款矢量路径；欢迎页字标在 `apps/desktop/renderer/assets/welcome-brand.svg`。
