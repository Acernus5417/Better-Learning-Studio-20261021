# Better Learning Studio —— 开发交接文档（面向接手 Agent）

> 目标：让新接手的 agent 在不读完全部源码的前提下，5 分钟内定位到「某个功能在哪个文件、接口长什么样、数据存在哪、改哪里不会炸」，并知道本仓库的编码与文档规范。
>
> 本文位于程序根目录下的 `开发文档/`。检测与反馈条目已按 `013dcffc` 及其后的本地三栏框架核对。当前实现与拟新增协议见[检测与反馈模块实现设计](检测与反馈模块-实现设计.md)和第 14 节。
> 忽略范围：DSH（DeepSeek Harness）底层自身的能力（agent loop、session 持久化、LLM 路由、sandbox、MCP 等）。文中只在「Studio 如何借用它们」时提及，不展开其内部实现。

---

## 0. 一句话理解这个项目

Better Learning Studio 是一个 **Windows Electron 桌面应用**：把一份学习资料（PDF/PPTX/DOCX/图片/文件夹）交给内置 Agent 流水线，产出一套 **纯 Markdown 课程包**（讲义、核心卡片、资料转写、Obsidian 风格双链），并在同一个窗口内提供阅读器 + 学习助手（可发 SVG/交互网页演示）。

它不是「一个网页」，而是三层：

```
Electron 主进程（窗口/托盘/更新/打包）
   └─ 子进程 desktop-host（Node，跑 DSH Web 服务 + 课程 API，仅监听 127.0.0.1 随机端口）
        └─ 浏览器端 React 客户端（Studio 模式：课程工作台替换默认会话工作区）
```

课程是**普通文件夹**，不依赖外部 Obsidian；没有配置模型供应商时，聊天与生成不可用，但阅读/搜索/图谱仍可工作。

---

## 1. 五分钟定位表

| 我想改… | 去这里 |
| --- | --- |
| 课程生成阶段、门禁、`course_workflow` 工具 | `apps/desktop-host/src/course-workflow-api.ts`、`course-workflow.ts` |
| 阶段"真的通过了吗"的校验 | `apps/desktop-host/src/course-stage-verifier.ts` |
| 课程列表/读取/保存/改名/搜索/图谱 HTTP 接口 | `apps/desktop-host/src/course-library-api.ts` → `course-library.ts` |
| 讲义/卡片/路径等 Python 机械脚本 | `apps/desktop/resources/workflows/better-learning/scripts/` |
| 写作规范、模板、学科目录 | `apps/desktop/resources/workflows/better-learning/references/`、`assets/templates/` |
| 学习助手（tutor）行为 | `apps/desktop/resources/skills/`、`apps/desktop-host/src/course-study*.ts` |
| 阅读器/大纲/图谱/文件树 UI | `packages/client/ui-workspace/src/client/course/` |
| 检测与反馈三栏与后续实现 | `course/Assessment.tsx`、`course/assessment-model.ts`、[实现设计](检测与反馈模块-实现设计.md) |
| UI 插槽与页面挂载 | `packages/client/ui-workspace/src/client/course/apply.ts` |
| 前后端共享类型与 Markdown 解析 | `packages/util/course-document/src/` |
| Agent 预设（含检测会话） | `packages/bundle/web-app/presets/standard.patch.yml` |
| 启动、环境变量、打包 | `start-studio.ps1`、`apps/desktop/src/main.ts` |

---

## 2. 启动链路与运行形态

### 2.1 启动链路

1. `start-studio.ps1`（首次会先构建）或 `start.bat`（`-SkipBuild` 直接跑已有构建）。
   脚本写入：`DSH_HOME=%APPDATA%\BetterLearningStudio-DSH\dsh`、`BLS_STUDIO=1`、`BLS_WORKFLOW_ROOT=<repo>/apps/desktop/resources/workflows/better-learning`、`DSH_CLIENT_BUILD_PROFILE=better-learning`、`DSH_CLIENT_TITLE`，日志落 `.desktop-cache/startup-*.log`（自动脱敏 URL/token）。
2. Electron 主进程 `apps/desktop/src/main.ts`
   - 设 `BLS_COURSE_ROOT`（默认 `Documents/Better Learning Studio/course`）、`BLS_WORKFLOW_ROOT`、`BLS_STUDY_SKILLS_ROOT`（打包 / 开发两种根路径）。
   - 通过 `host-process.ts` **spawn 子进程** `apps/desktop-host`，用 IPC 交换 `ready(url)` / `fatal` / `shutdown` / `update-tasks` / `quit-inspection` / `platform-session`。
3. `apps/desktop-host/src/index.ts`
   - `runProfile({profile:'desktop'})` 启动 DSH Web 应用；端口由 `desktop-web-port.ts` 选空闲 loopback 端口（`BLS_WEB_PORT` 可固定，便于与已装 DSH 并存）。
   - 依次安装：Office 引擎解析 → 更新任务/退出检查 → 课程库 API（有 `BLS_COURSE_ROOT`）→ 工作流 API（有 `BLS_WORKFLOW_ROOT`）→ 平台会话转发 → 回报带鉴权的 URL。
4. 主进程创建 `BrowserWindow` 加载该 URL；`preload-app.ts` 通过 `contextBridge` 暴露 `__BLS_STUDIO__=true` 与宿主路径桥。
5. 客户端 `packages/client/ui-workspace/src/client/index.ts` 读到 `__BLS_STUDIO__` 后走**分支**：
   `installCourseWorkbench(ctx, uiWorkspace)` 接管 UI，**不再**注册默认的 workspace 会话浏览器（见该文件 137–140 行）。这是"Studio 模式"的唯一开关点。

### 2.2 磁盘位置

| 内容 | 位置 |
| --- | --- |
| 课程根 | `Documents/Better Learning Studio/course/<UUID>/`（`BLS_COURSE_ROOT` 可改） |
| 模型配置 / 会话库 | `%APPDATA%\BetterLearningStudio-DSH\dsh`（`DSH_HOME`） |
| 启动日志 | `<repo>/.desktop-cache/startup-*.log` |
| 构建产物 | `apps/desktop/.desktop-build/`、各包 `lib/` |

### 2.3 相关环境变量

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `BLS_STUDIO` | 标记 Studio 运行形态（主进程置 1） | — |
| `BLS_COURSE_ROOT` | 课程库根目录 | `Documents/Better Learning Studio/course` |
| `BLS_WORKFLOW_ROOT` | 工作流资源根（`references/`、`assets/`、`scripts/`） | 打包 `<resources>/workflows/better-learning` |
| `BLS_STUDY_SKILLS_ROOT` | 学习技能根（`study-*`） | 打包 `<resources>/skills` |
| `BLS_WEB_PORT` | 固定 Web 端口（调试用） | 自动选空闲端口 |
| `BLS_WATCHDOG_INTERVAL_MS` / `BLS_WATCHDOG_SILENT_MS` | 转写看门狗周期 / 静默阈值 | `90000` / `900000` |
| `DSH_HOME` | Harness 数据目录 | `%APPDATA%\BetterLearningStudio-DSH\dsh` |

---

## 3. 核心功能清单

| 功能 | 用户入口 | Host 实现 | 客户端实现 | 主要持久化 |
| --- | --- | --- | --- | --- |
| 课程目录 / 首页 | 左侧图标栏 Home | `course-library.ts#list/create/overview` | `course/Workbench.tsx#CourseSidebar/CourseHome` | `.studio/course.json` |
| 新建课程 | 新建按钮 / Ctrl+N（重映射 `session.new`） | `create`（建目录 + Workspace + 首页 md） | `apply.ts#face.create` | 课程目录 |
| 导入课程（拷贝文件夹） | 课程菜单「导入课程」 | `course-import.ts` + `importCourse` | `course/Import.tsx` | 新 UUID 目录 |
| Markdown 阅读 | 文件树点开 | `read` / `view(kind=read)` | `course/DocumentView.tsx`、`Chunks.tsx`、`Math.tsx` | `.studio/index/course.sqlite`（可重建） |
| 编辑保存（CAS） | 阅读/编辑图标 | `save`（比对 SHA-256 version） | `DocumentView.tsx`（CodeMirror 6） | `.studio/revisions/<version>.md` |
| 新建/删除文件 | 文件树右键菜单 | `createFile` / `trash`（移入本地回收站） | `course/FileTree.tsx` | `.studio/trash/<uuid>/` |
| 重命名（含链接重写） | 文件树右键 | `renameFile`（先预览 token 再提交 + 日志） | `FileTree.tsx` | `.studio/revisions/rename-*/` |
| 全文搜索 | 侧栏搜索 | `search`（SQLite FTS5 trigram，<3 字回退 `instr`） | `Workbench.tsx#SearchField` | `course.sqlite` |
| 大纲 / 思维导图 | 右侧栏 outline / mindMap | 由 `read` 返回的 headings 派生 | `Outline.tsx`、`OutlineMindMap.tsx` | — |
| 反链 / 文件图谱 | 右侧栏 links / graph | `links` / `graph` | `Graph.tsx`、`GraphSettings.tsx` | `.studio/index/graph.json` |
| 生成课程（7 阶段工作流） | 首页「生成」→ 进入生成会话 | `course-workflow-api.ts` + `course-workflow.ts` | 复用会话 UI | `_工作区/内置工作流.json` |
| 资料导入（聊天附件） | 会话里拖入附件 | `course-attachments.ts`（只取真人消息里的持久附件） | 会话组件 | `_工作区/资料索引.json`、`原始资料/` |
| 视觉探针 | 工作流 `probe` | `course-vision-probe.ts` + 子代理 `better-learning-probe` | — | `_工作区/能力探针/current.json` |
| 批量视觉转写 | 工作流 `transcribe-batch` | `course-transcription-batch.ts` + `better-learning-vision` | — | `_工作区/转写任务.json`、`转写尝试/` |
| 转写看门狗 / 恢复 | 自动 + `watchdog`/`resume` | `course-watchdog*.ts`、`course-transcription-recovery.ts` | 右侧状态条 | 同上台账 |
| Office 整页渲染 | `prepare-transcription` 内部 | `course-office-renders.ts` + `office.ts`（LibreOffice Kit） | — | `_工作区/office渲染/`、`office渲染报告.json` |
| 语义排版（教学加粗/荧光） | `run-step lesson-commit / cards-finalize` | `course-presentation.ts` + `better-learning-presentation` | `Presentation.tsx` | `.betterlearning/presentation/*.json` |
| 学习助手（tutor） | 阅读页右侧 Aide 面板 | `course-library-api.ts#session(role=learning)` + `course-study.ts` | `Workbench.tsx#CourseRightPanel` | `.studio/course.json.learningSessionId` |
| 选段动作（讲解/具象化/要点/测验/讨论） | 选中文本浮条 | `study-action` → `course-study.ts` | `SelectionActions.tsx` | 会话消息（带 `course-study-action` 来源） |
| 对话内可视化 | 助手用 `study_show` 发布 | `course-study-display.ts` | `StudyDisplay.tsx`、`InteractivePage.tsx` | `.studio/study-media/` |
| 答案转笔记 | 助手消息「记入笔记」 | `course-notes.ts#writeCourseNote` | `Notes.tsx` | `笔记/<文档名>-笔记.md` |
| 引用（quote） | 选中文本「引用」 | `quote` / `saved-quote` | `quotes.tsx`、`chat-links.ts` | 内存 + 会话消息 |
| 检测与反馈框架 | 课程阅读下方「检测与反馈」 | `session(role=assessment)`、首次建 `测验反馈/` | `Assessment.tsx`、`assessment-model.ts`、`selectAssessment` | `.studio/course.json.assessmentSessionId`、课程内可见题目目录 |
| 打包与交付校验 | 工作流 `package` → `complete-stage` | `runCourseStep` + `validate_package.py --mode packaged` | — | `_工作区/打包检查.json` |

---

## 4. 架构与模块划分

### 4.1 分层与依赖方向（重要）

```
packages/util/course-document      ← 纯 TS 库：Markdown 解析、类型、引用序列化（Host 与 Client 共用）
        ↑                      ↑
apps/desktop-host/src       packages/client/ui-workspace/src/client/course
（Node，权威：文件、校验、状态机）   （浏览器，仅展示与请求）
        ↑ HTTP / 资源协议               │
        └──────────────────────────────┘
apps/desktop/src            ← Electron 外壳（窗口、进程、更新、打包）
packages/bundle/web-app     ← 预设与 profile（agent persona / 工具集）
```

关键原则（改代码前请先接受）：

- **权威在 Host**：客户端不发号施令，只调 API；所有"是否通过"由 Host + Python 校验脚本判定，模型自述无效。
- **课程正文是普通 Markdown**：UI 的排版/合并/折叠都不改写源文件；派生数据（索引、图谱、before-image、排版元数据）全部放进 `.studio/` 或 `.betterlearning/`。
- **客户端不读文件系统**：所有读取走 `POST /api/better-learning/courses`（`view` 条件读）。
- **共享契约只有一份**：改类型先改 `util/course-document`，两端同时编译。

### 4.2 Host 模块表（`apps/desktop-host/src/`）

| 文件 | 行数量级 | 职责 | 关键导出 |
| --- | --- | --- | --- |
| `index.ts` | 144 | 进程入口：启动 profile、装 API、IPC | `main` |
| `course-library-api.ts` | 314 | **课程库 HTTP 门面** + 学习会话绑定 + `course_read` 工具 | `installCourseLibraryApi` |
| `course-workflow-api.ts` | 626 | **工作流 HTTP 门面** + `course_workflow` 工具 + guide/step 白名单 | `installCourseWorkflowApi`、`resolveAgentCourse`、`createAgentCourse`、`requireHumanCourseConfirmation`、`discoverSavedCourses` |
| `course-library.ts` | 1213 | 课程库核心：路径准入、读写、CAS、重命名、搜索、图谱、媒体 | `CourseLibrary`、`CourseLibraryError`、`CourseSessionFactory` |
| `course-workflow.ts` | 327 | **阶段状态机**（唯一游标写者） | `CourseWorkflow`、`COURSE_STAGES`、`CourseStage`、`CourseWorkflowState` |
| `course-stage-verifier.ts` | 393 | 各阶段真实产物校验（调 Python） | `createCourseStageVerifier`、`runCourseScript`、`runCourseMaterials`、`runCourseInventory`、`inspectCoursePlan`、`writeCourseConfirmation` |
| `course-transcription-batch.ts` | 179 | 一次整批视觉转写派发/收集 | `CourseTranscriptionBatchService` |
| `course-transcription-recovery.ts` | 52 | 恢复前核对已停止成员、释放预约 | `recoverStoppedCourseAttempts` |
| `course-vision-probe.ts` | 50 | 随机图片探针 | `CourseVisionProbeService` |
| `course-watchdog.ts` / `course-watchdog-service.ts` | 87 / 179 | 台账巡检 + 定时器 + 只提醒一次 | `CourseWatchdogService` |
| `course-visual-child.ts` | 67 | 视觉/排版子代理的启动与工具白名单 | `startCourseVisualChild`、`installCourseVisualChildPolicy` |
| `course-presentation.ts` / `course-presentation-read.ts` | 416 / 57 | 语义排版请求、审核、落盘（`semantic-v1`） | `CoursePresentationService`、`enableCoursePresentation` |
| `course-study.ts` | 256 | 选段动作 → 会话消息（技能渲染 + 引用） | `runCourseStudyAction`、`courseStudyPrompt`、`CourseStudyError` |
| `course-study-skill.ts` | 34 | 给学习会话注入 `study_skill` 工具 | `registerCourseStudySkill` |
| `course-study-display.ts` | 188 | `study_show` 工具 + 展示投影 + `/study-media` 路由 | `installCourseStudyDisplay` |
| `course-notes.ts` | 99 | 学习答案投影 + 追加笔记 | `courseStudyRepliesProjection`、`writeCourseNote` |
| `course-graph-index.ts` / `-cache.ts` / `-links.ts` | 127 / 106 / 49 | 关系索引、快照、属性 WikiLink | `CourseGraphIndex`、`readGraphSnapshot`/`writeGraphSnapshot` |
| `course-index.ts` | 97 | `.studio/index/course.sqlite`（元数据 + FTS） | `openCourseIndex`、`readIndexedDocument`、`writeIndexedDocument` |
| `course-read-cache.ts` / `-read-batch.ts` / `-read-worker.ts` | 263 / 39 / 62 | 字节上限解析缓存 + 单 Worker + 请求级准入 | `CourseReadCache`、`CourseReadBatch` |
| `course-import.ts` | 104 | 导入前检查/拷贝（拒绝链接、自导入、>20000 项） | `inspectCourseImport`、`copyCourseImport`、`CourseImportError` |
| `course-attachments.ts` | 281 | 从真人消息导入附件/文件夹引用 | `importCourseAttachments`、`refreshCourseInventory`、`humanFolderMentions` |
| `course-office-renders.ts` | 151 | 转写前导出 Office 整页 | `prepareOfficeRenders` |
| `office.ts` / `office-engine.ts` | 48 / 48 | 捆绑 Office 技能与 LibreOffice Kit 路径 | `bundledOfficePaths` |
| `course-demo.ts` | 28 | `/course-demo` 隔离页面路由 | `registerCourseDemo`、`studyPageHeaders` |
| `desktop-web-port.ts` | 29 | 选空闲端口 | `desktopWebPort` |
| `platform-session.ts` / `update-tasks.ts` / `quit-inspection.ts` | 36 / 62 / 40 | Electron IPC 支撑 | `install*` |
| `cli.ts` / `windows-cli-signals.ts` | 36 / 23 | 打包后 CLI 入口 | — |

### 4.3 客户端模块表（`packages/client/ui-workspace/src/client/course/`）

| 文件 | 行数 | 职责 |
| --- | --- | --- |
| `apply.ts` | 520 | **工作台装配**：注入服务、注册所有 slot、定义 `CourseInjected` 行为、快捷键、`conversation/file-open` 处理 |
| `Workbench.tsx` | 1249 | 主界面：侧栏课程列表、文件导航、阅读工作台、搜索、右侧面板、阅读器浮层控件 |
| `DocumentView.tsx` | 804 | 阅读 + 编辑（CodeMirror 6）、选中、保存、脏标记、导航 |
| `CoreCardsCanvas.tsx` | 548 | 核心知识点卡片画布（拖拽布局） |
| `core-cards.ts` / `core-card-layout.ts` | 219 / 126 | 卡片文档解析与布局持久化 |
| `Chunks.tsx` | 77 | 大文档分块渐进挂载 |
| `Graph.tsx` / `GraphSettings.tsx` / `graph-settings.ts` / `graph-layout.ts` | 230 / 397 / 132 / — | 文件图谱渲染、物理 Worker、每课程设置 |
| `Outline.tsx` / `OutlineMindMap.tsx` | — / 172 | 大纲、思维导图 |
| `Assessment.tsx` / `assessment-model.ts` | — | 检测目录、会话、导图、知识块映射和统一选择目标 |
| `Math.tsx` | 174 | KaTeX |
| `SelectionActions.tsx` | 143 | 选中浮条（5 个学习动作 + 引用） |
| `StudyDisplay.tsx` / `InteractivePage.tsx` | 122 / — | 发布的可视化卡片、隔离 HTML 页 |
| `Notes.tsx` | 253 | 笔记选择/预览/追加 |
| `quotes.tsx` / `chat-links.ts` | 82 / 73 | 引用 chip、正文链接定位 |
| `resources.ts` | 249 | `courseRequest`、`courseAddress`、资源 provider（`coursework` / `coursechat`） |
| `store.ts` | 114 | 视图状态（选中课程/路径/锚点/历史/右侧栏/未保存…） |
| `Presentation.tsx` | 66 | Markdown 美化开关、隐藏推理开关 |
| `locales.ts` | 447 | `course` 命名空间的中英文案（**UI 文案唯一来源**） |
| `Import.tsx` | 115 | 拖入文件夹导入对话框 |
| `FileTree.tsx` | 169 | 文件树（动画文件夹、键盘遍历、右键菜单） |
| `reading-navigation.ts` / `reading-tree.ts` / `features.ts` / `study-chat.ts` | — | 导航、可读树、能力判定、聊天呈现规则 |

同目录外的相关文件：`src/client/index.ts`（Studio 分支入口）、`src/client/navigation.ts`（`UiWorkspaceService`，`openSession` 等）。

### 4.4 共享契约包（`packages/util/course-document/src/`）

| 文件 | 内容 |
| --- | --- |
| `index.ts` | `parseCourseDocument`、`resolveCourseLink`、`createCourseLinkResolver`、`serializeCourseQuote`；类型 `CourseId`、`CourseRecord`、`CourseFile`、`CourseFileContent`、`CourseQuote`、`CourseDocument`、`CourseNode` |
| `study-actions.ts` | `CourseStudyAction = 'explain'\|'example'\|'summarize'\|'quiz'\|'discuss'`，`studyActionSkill()` → `study-<action>` |
| `study-display.ts` | `STUDY_DISPLAY_TOOL='study_show'`、`STUDY_VISUAL_FENCE='study-visual'`、`STUDY_VISUAL_ID`、控件枚举、媒体类型 |
| `study-notes.ts` | `organizeCourseNotes`（纯函数，去重、排序，不发模型请求） |
| `presentation.ts` | `presentationBlocks`、`presentationSignature`、`validatePresentationAnnotations`、`readCoursePresentation` |
| `reading.ts` | `courseReadingTree`（安全折叠块归一化，不改 offset） |
| `graph.ts` / `core-card-layout.ts` | 图谱与卡片布局类型 |

---

## 5. 对外接口

### 5.1 HTTP API（全部同源 + 鉴权，仅 loopback）

路由注册点：`course-library-api.ts`、`course-study-display.ts`、`course-demo.ts`、`course-workflow-api.ts`（都走 `ctx.connection.fetch.register`）。

| 方法 | 路径 | 请求 | 响应 | 位置 |
| --- | --- | --- | --- | --- |
| POST | `/api/better-learning/courses` | JSON `{action, ...}`，body ≤ 4.3 MB | JSON 结果；错误 `{error, code?, sessionId?}`，状态码 400/409/413/415/404 | `course-library-api.ts:129` |
| GET | `/api/better-learning/course-asset?id&path` | query | 二进制（pdf/png/jpg/gif/webp/bmp/svg），带 CSP/nosniff | `course-library-api.ts:287` |
| GET | `/api/better-learning/course-demo?id&path` | 仅 `附件/可视化/*.html` | HTML（`sandbox allow-scripts`） | `course-demo.ts:12` |
| GET | `/api/better-learning/study-media?id&asset` | query | 已发布帧/HTML（不可变缓存） | `course-study-display.ts:169` |
| POST | `/api/better-learning/workflow` | `{workspaceId, course, action, model?, reason?}`，body ≤ 16 KB | JSON 状态；错误 409 | `course-workflow-api.ts:507` |

#### `/courses` 的 action 全表（`course-library-api.ts`）

| action | 必填字段 | 语义 |
| --- | --- | --- |
| `list` | — | 课程目录 |
| `inspect-import` | `source` | 只读检查待导入目录（不建 Workspace、不拷贝） |
| `import` | `source` | 拷贝为新课程并排入图谱索引 |
| `create` | `name` | 新建课程（1–120 字符） |
| `view` | `kind,id,path,known` | **条件读**：`revision` 未变则省略 `value`；`kind` ∈ `list`/`read`/`overview`/`links`/`search`/`saved-quote`/`graph` |
| `overview` | `id` | 课程 + 文件树 |
| `session` | `id,role` | `role` = `generation` / `learning` / `assessment`，返回 `{sessionId}`。`assessment` 首次打开时创建测验根目录 |
| `read` | `id,path` | 返回 `{path,text,version,document,presentation?,reading?}`（仅 md/markdown/txt，≤ 4 MiB） |
| `save` | `id,path,text,version` | CAS 保存；版本不符 → 409 |
| `create-file` | `id,path,directory` | 独占新建（不覆盖） |
| `trash` | `id,path` | 移入 `.studio/trash/<uuid>/` |
| `rename` | `id,from,to,commit,token?` | `commit=false` 返回预览 token 与受影响文件；`commit=true` 校验 token 后执行 |
| `search` | `id,query` | `{path,excerpt}[]`，查询 ≤ 200 字符 |
| `graph` / `links` | `id` | 图谱数据 / 链接行 |
| `read-card-layout` / `save-card-layout` | `id,path,layout?` | 核心卡片画布布局 |
| `graph-layout` | `id,layout` | 保存图谱坐标/相机 |
| `study-action` | `id,kind,path,version,start,end,operationId?` | 选段动作入队到学习会话 |
| `append-note` | `id,sessionId,path,text,operationId,messageIds` | 追加笔记（幂等） |
| `quote` | `id,path,version,start,end` | 生成不可变引用 |
| `saved-quote` | `id,quoteId` | 读取引用 + 当前是否仍一致 |

#### `/workflow` 的 action（**只允许 9 个**）

`inspect`、`initialize`、`change-model`、`start`、`complete-stage`、`pause`、`reconcile`、`resume`、`watchdog`。
其余（`propose`、`confirm`、`create-course`、`import-attachments`、`guide`、`run-step`、`probe`、`transcribe-batch` 等）**只对模型工具开放**，因为需要"真人直发轮次"等会话上下文。

### 5.2 资源协议（客户端 ↔ Host 的响应式通道）

客户端不轮询 REST，而是注册两个 `ResourceProvider`（`course/resources.ts`）：

| 协议 | 地址形态 | 说明 |
| --- | --- | --- |
| `coursework` | `dsh-resource://coursework/view?action=<kind>&id=<courseId>&path=<arg>` | 内部循环调 `POST /courses {action:'view', known:<上一版 revision>}`；服务端未变即不返回 `value`；每 5 s 兜底刷新，本地失效信号（文件监听 → `library.reads.invalidate` + `scheduleGraph`）会立即唤醒；快照按地址 LRU（≤32 条 / 64 MiB） |
| `coursechat` | `dsh-resource://coursechat/session?session=<sessionId>` | 绑定并保活课程会话（`ctx.sessions.retain`），供阅读右栏和检测中栏使用 |

客户端请求统一走 `courseRequest()`：`fetch('/api/better-learning/courses', {credentials:'same-origin'})`，失败抛 `CourseRequestError`（携带 `code` 供本地化）。

### 5.3 Studio 模型可见工具

| 工具 | 注册位置 | 可见范围 | 参数 |
| --- | --- | --- | --- |
| `course_workflow` | `course-workflow-api.ts:534` | 生成会话（root agent） | `action`（21 个枚举）、`course`、`section`、`step`、`lesson`、`summary`、`reason`；`timeoutMs=330000` |
| `course_read` | `course-library-api.ts:100` | 匹配课程并获工具授权的生成或学习会话 | `path`（课程相对），返回 `{path,version,text}` |
| `study_skill` | `course-study-skill.ts` | 学习会话 | `name?`（省略则列目录） |
| `study_show` | `course-study-display.ts` | 学习会话 | `id`（必填，`^[a-z][a-z0-9-]{0,47}# Better Learning Studio —— 开发交接文档（面向接手 Agent）

> 目标：让新接手的 agent 在不读完全部源码的前提下，5 分钟内定位到「某个功能在哪个文件、接口长什么样、数据存在哪、改哪里不会炸」，并知道本仓库的编码与文档规范。
>
> 本文位于程序根目录下的 `开发文档/`。检测与反馈条目已按 `013dcffc` 及其后的本地三栏框架核对。当前实现与拟新增协议见[检测与反馈模块实现设计](检测与反馈模块-实现设计.md)和第 14 节。
> 忽略范围：DSH（DeepSeek Harness）底层自身的能力（agent loop、session 持久化、LLM 路由、sandbox、MCP 等）。文中只在「Studio 如何借用它们」时提及，不展开其内部实现。

---

## 0. 一句话理解这个项目

Better Learning Studio 是一个 **Windows Electron 桌面应用**：把一份学习资料（PDF/PPTX/DOCX/图片/文件夹）交给内置 Agent 流水线，产出一套 **纯 Markdown 课程包**（讲义、核心卡片、资料转写、Obsidian 风格双链），并在同一个窗口内提供阅读器 + 学习助手（可发 SVG/交互网页演示）。

它不是「一个网页」，而是三层：

```
Electron 主进程（窗口/托盘/更新/打包）
   └─ 子进程 desktop-host（Node，跑 DSH Web 服务 + 课程 API，仅监听 127.0.0.1 随机端口）
        └─ 浏览器端 React 客户端（Studio 模式：课程工作台替换默认会话工作区）
```

课程是**普通文件夹**，不依赖外部 Obsidian；没有配置模型供应商时，聊天与生成不可用，但阅读/搜索/图谱仍可工作。

---

## 1. 五分钟定位表

| 我想改… | 去这里 |
| --- | --- |
| 课程生成阶段、门禁、`course_workflow` 工具 | `apps/desktop-host/src/course-workflow-api.ts`、`course-workflow.ts` |
| 阶段"真的通过了吗"的校验 | `apps/desktop-host/src/course-stage-verifier.ts` |
| 课程列表/读取/保存/改名/搜索/图谱 HTTP 接口 | `apps/desktop-host/src/course-library-api.ts` → `course-library.ts` |
| 讲义/卡片/路径等 Python 机械脚本 | `apps/desktop/resources/workflows/better-learning/scripts/` |
| 写作规范、模板、学科目录 | `apps/desktop/resources/workflows/better-learning/references/`、`assets/templates/` |
| 学习助手（tutor）行为 | `apps/desktop/resources/skills/`、`apps/desktop-host/src/course-study*.ts` |
| 阅读器/大纲/图谱/文件树 UI | `packages/client/ui-workspace/src/client/course/` |
| 检测与反馈三栏与后续实现 | `course/Assessment.tsx`、`course/assessment-model.ts`、[实现设计](检测与反馈模块-实现设计.md) |
| UI 插槽与页面挂载 | `packages/client/ui-workspace/src/client/course/apply.ts` |
| 前后端共享类型与 Markdown 解析 | `packages/util/course-document/src/` |
| Agent 预设（含检测会话） | `packages/bundle/web-app/presets/standard.patch.yml` |
| 启动、环境变量、打包 | `start-studio.ps1`、`apps/desktop/src/main.ts` |

---

## 2. 启动链路与运行形态

### 2.1 启动链路

1. `start-studio.ps1`（首次会先构建）或 `start.bat`（`-SkipBuild` 直接跑已有构建）。
   脚本写入：`DSH_HOME=%APPDATA%\BetterLearningStudio-DSH\dsh`、`BLS_STUDIO=1`、`BLS_WORKFLOW_ROOT=<repo>/apps/desktop/resources/workflows/better-learning`、`DSH_CLIENT_BUILD_PROFILE=better-learning`、`DSH_CLIENT_TITLE`，日志落 `.desktop-cache/startup-*.log`（自动脱敏 URL/token）。
2. Electron 主进程 `apps/desktop/src/main.ts`
   - 设 `BLS_COURSE_ROOT`（默认 `Documents/Better Learning Studio/course`）、`BLS_WORKFLOW_ROOT`、`BLS_STUDY_SKILLS_ROOT`（打包 / 开发两种根路径）。
   - 通过 `host-process.ts` **spawn 子进程** `apps/desktop-host`，用 IPC 交换 `ready(url)` / `fatal` / `shutdown` / `update-tasks` / `quit-inspection` / `platform-session`。
3. `apps/desktop-host/src/index.ts`
   - `runProfile({profile:'desktop'})` 启动 DSH Web 应用；端口由 `desktop-web-port.ts` 选空闲 loopback 端口（`BLS_WEB_PORT` 可固定，便于与已装 DSH 并存）。
   - 依次安装：Office 引擎解析 → 更新任务/退出检查 → 课程库 API（有 `BLS_COURSE_ROOT`）→ 工作流 API（有 `BLS_WORKFLOW_ROOT`）→ 平台会话转发 → 回报带鉴权的 URL。
4. 主进程创建 `BrowserWindow` 加载该 URL；`preload-app.ts` 通过 `contextBridge` 暴露 `__BLS_STUDIO__=true` 与宿主路径桥。
5. 客户端 `packages/client/ui-workspace/src/client/index.ts` 读到 `__BLS_STUDIO__` 后走**分支**：
   `installCourseWorkbench(ctx, uiWorkspace)` 接管 UI，**不再**注册默认的 workspace 会话浏览器（见该文件 137–140 行）。这是"Studio 模式"的唯一开关点。

### 2.2 磁盘位置

| 内容 | 位置 |
| --- | --- |
| 课程根 | `Documents/Better Learning Studio/course/<UUID>/`（`BLS_COURSE_ROOT` 可改） |
| 模型配置 / 会话库 | `%APPDATA%\BetterLearningStudio-DSH\dsh`（`DSH_HOME`） |
| 启动日志 | `<repo>/.desktop-cache/startup-*.log` |
| 构建产物 | `apps/desktop/.desktop-build/`、各包 `lib/` |

### 2.3 相关环境变量

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `BLS_STUDIO` | 标记 Studio 运行形态（主进程置 1） | — |
| `BLS_COURSE_ROOT` | 课程库根目录 | `Documents/Better Learning Studio/course` |
| `BLS_WORKFLOW_ROOT` | 工作流资源根（`references/`、`assets/`、`scripts/`） | 打包 `<resources>/workflows/better-learning` |
| `BLS_STUDY_SKILLS_ROOT` | 学习技能根（`study-*`） | 打包 `<resources>/skills` |
| `BLS_WEB_PORT` | 固定 Web 端口（调试用） | 自动选空闲端口 |
| `BLS_WATCHDOG_INTERVAL_MS` / `BLS_WATCHDOG_SILENT_MS` | 转写看门狗周期 / 静默阈值 | `90000` / `900000` |
| `DSH_HOME` | Harness 数据目录 | `%APPDATA%\BetterLearningStudio-DSH\dsh` |

---

## 3. 核心功能清单

| 功能 | 用户入口 | Host 实现 | 客户端实现 | 主要持久化 |
| --- | --- | --- | --- | --- |
| 课程目录 / 首页 | 左侧图标栏 Home | `course-library.ts#list/create/overview` | `course/Workbench.tsx#CourseSidebar/CourseHome` | `.studio/course.json` |
| 新建课程 | 新建按钮 / Ctrl+N（重映射 `session.new`） | `create`（建目录 + Workspace + 首页 md） | `apply.ts#face.create` | 课程目录 |
| 导入课程（拷贝文件夹） | 课程菜单「导入课程」 | `course-import.ts` + `importCourse` | `course/Import.tsx` | 新 UUID 目录 |
| Markdown 阅读 | 文件树点开 | `read` / `view(kind=read)` | `course/DocumentView.tsx`、`Chunks.tsx`、`Math.tsx` | `.studio/index/course.sqlite`（可重建） |
| 编辑保存（CAS） | 阅读/编辑图标 | `save`（比对 SHA-256 version） | `DocumentView.tsx`（CodeMirror 6） | `.studio/revisions/<version>.md` |
| 新建/删除文件 | 文件树右键菜单 | `createFile` / `trash`（移入本地回收站） | `course/FileTree.tsx` | `.studio/trash/<uuid>/` |
| 重命名（含链接重写） | 文件树右键 | `renameFile`（先预览 token 再提交 + 日志） | `FileTree.tsx` | `.studio/revisions/rename-*/` |
| 全文搜索 | 侧栏搜索 | `search`（SQLite FTS5 trigram，<3 字回退 `instr`） | `Workbench.tsx#SearchField` | `course.sqlite` |
| 大纲 / 思维导图 | 右侧栏 outline / mindMap | 由 `read` 返回的 headings 派生 | `Outline.tsx`、`OutlineMindMap.tsx` | — |
| 反链 / 文件图谱 | 右侧栏 links / graph | `links` / `graph` | `Graph.tsx`、`GraphSettings.tsx` | `.studio/index/graph.json` |
| 生成课程（7 阶段工作流） | 首页「生成」→ 进入生成会话 | `course-workflow-api.ts` + `course-workflow.ts` | 复用会话 UI | `_工作区/内置工作流.json` |
| 资料导入（聊天附件） | 会话里拖入附件 | `course-attachments.ts`（只取真人消息里的持久附件） | 会话组件 | `_工作区/资料索引.json`、`原始资料/` |
| 视觉探针 | 工作流 `probe` | `course-vision-probe.ts` + 子代理 `better-learning-probe` | — | `_工作区/能力探针/current.json` |
| 批量视觉转写 | 工作流 `transcribe-batch` | `course-transcription-batch.ts` + `better-learning-vision` | — | `_工作区/转写任务.json`、`转写尝试/` |
| 转写看门狗 / 恢复 | 自动 + `watchdog`/`resume` | `course-watchdog*.ts`、`course-transcription-recovery.ts` | 右侧状态条 | 同上台账 |
| Office 整页渲染 | `prepare-transcription` 内部 | `course-office-renders.ts` + `office.ts`（LibreOffice Kit） | — | `_工作区/office渲染/`、`office渲染报告.json` |
| 语义排版（教学加粗/荧光） | `run-step lesson-commit / cards-finalize` | `course-presentation.ts` + `better-learning-presentation` | `Presentation.tsx` | `.betterlearning/presentation/*.json` |
| 学习助手（tutor） | 阅读页右侧 Aide 面板 | `course-library-api.ts#session(role=learning)` + `course-study.ts` | `Workbench.tsx#CourseRightPanel` | `.studio/course.json.learningSessionId` |
| 选段动作（讲解/具象化/要点/测验/讨论） | 选中文本浮条 | `study-action` → `course-study.ts` | `SelectionActions.tsx` | 会话消息（带 `course-study-action` 来源） |
| 对话内可视化 | 助手用 `study_show` 发布 | `course-study-display.ts` | `StudyDisplay.tsx`、`InteractivePage.tsx` | `.studio/study-media/` |
| 答案转笔记 | 助手消息「记入笔记」 | `course-notes.ts#writeCourseNote` | `Notes.tsx` | `笔记/<文档名>-笔记.md` |
| 引用（quote） | 选中文本「引用」 | `quote` / `saved-quote` | `quotes.tsx`、`chat-links.ts` | 内存 + 会话消息 |
| 检测与反馈框架 | 课程阅读下方「检测与反馈」 | `session(role=assessment)`、首次建 `测验反馈/` | `Assessment.tsx`、`assessment-model.ts`、`selectAssessment` | `.studio/course.json.assessmentSessionId`、课程内可见题目目录 |
| 打包与交付校验 | 工作流 `package` → `complete-stage` | `runCourseStep` + `validate_package.py --mode packaged` | — | `_工作区/打包检查.json` |

---

## 4. 架构与模块划分

### 4.1 分层与依赖方向（重要）

```
packages/util/course-document      ← 纯 TS 库：Markdown 解析、类型、引用序列化（Host 与 Client 共用）
        ↑                      ↑
apps/desktop-host/src       packages/client/ui-workspace/src/client/course
（Node，权威：文件、校验、状态机）   （浏览器，仅展示与请求）
        ↑ HTTP / 资源协议               │
        └──────────────────────────────┘
apps/desktop/src            ← Electron 外壳（窗口、进程、更新、打包）
packages/bundle/web-app     ← 预设与 profile（agent persona / 工具集）
```

关键原则（改代码前请先接受）：

- **权威在 Host**：客户端不发号施令，只调 API；所有"是否通过"由 Host + Python 校验脚本判定，模型自述无效。
- **课程正文是普通 Markdown**：UI 的排版/合并/折叠都不改写源文件；派生数据（索引、图谱、before-image、排版元数据）全部放进 `.studio/` 或 `.betterlearning/`。
- **客户端不读文件系统**：所有读取走 `POST /api/better-learning/courses`（`view` 条件读）。
- **共享契约只有一份**：改类型先改 `util/course-document`，两端同时编译。

### 4.2 Host 模块表（`apps/desktop-host/src/`）

| 文件 | 行数量级 | 职责 | 关键导出 |
| --- | --- | --- | --- |
| `index.ts` | 144 | 进程入口：启动 profile、装 API、IPC | `main` |
| `course-library-api.ts` | 314 | **课程库 HTTP 门面** + 学习会话绑定 + `course_read` 工具 | `installCourseLibraryApi` |
| `course-workflow-api.ts` | 626 | **工作流 HTTP 门面** + `course_workflow` 工具 + guide/step 白名单 | `installCourseWorkflowApi`、`resolveAgentCourse`、`createAgentCourse`、`requireHumanCourseConfirmation`、`discoverSavedCourses` |
| `course-library.ts` | 1213 | 课程库核心：路径准入、读写、CAS、重命名、搜索、图谱、媒体 | `CourseLibrary`、`CourseLibraryError`、`CourseSessionFactory` |
| `course-workflow.ts` | 327 | **阶段状态机**（唯一游标写者） | `CourseWorkflow`、`COURSE_STAGES`、`CourseStage`、`CourseWorkflowState` |
| `course-stage-verifier.ts` | 393 | 各阶段真实产物校验（调 Python） | `createCourseStageVerifier`、`runCourseScript`、`runCourseMaterials`、`runCourseInventory`、`inspectCoursePlan`、`writeCourseConfirmation` |
| `course-transcription-batch.ts` | 179 | 一次整批视觉转写派发/收集 | `CourseTranscriptionBatchService` |
| `course-transcription-recovery.ts` | 52 | 恢复前核对已停止成员、释放预约 | `recoverStoppedCourseAttempts` |
| `course-vision-probe.ts` | 50 | 随机图片探针 | `CourseVisionProbeService` |
| `course-watchdog.ts` / `course-watchdog-service.ts` | 87 / 179 | 台账巡检 + 定时器 + 只提醒一次 | `CourseWatchdogService` |
| `course-visual-child.ts` | 67 | 视觉/排版子代理的启动与工具白名单 | `startCourseVisualChild`、`installCourseVisualChildPolicy` |
| `course-presentation.ts` / `course-presentation-read.ts` | 416 / 57 | 语义排版请求、审核、落盘（`semantic-v1`） | `CoursePresentationService`、`enableCoursePresentation` |
| `course-study.ts` | 256 | 选段动作 → 会话消息（技能渲染 + 引用） | `runCourseStudyAction`、`courseStudyPrompt`、`CourseStudyError` |
| `course-study-skill.ts` | 34 | 给学习会话注入 `study_skill` 工具 | `registerCourseStudySkill` |
| `course-study-display.ts` | 188 | `study_show` 工具 + 展示投影 + `/study-media` 路由 | `installCourseStudyDisplay` |
| `course-notes.ts` | 99 | 学习答案投影 + 追加笔记 | `courseStudyRepliesProjection`、`writeCourseNote` |
| `course-graph-index.ts` / `-cache.ts` / `-links.ts` | 127 / 106 / 49 | 关系索引、快照、属性 WikiLink | `CourseGraphIndex`、`readGraphSnapshot`/`writeGraphSnapshot` |
| `course-index.ts` | 97 | `.studio/index/course.sqlite`（元数据 + FTS） | `openCourseIndex`、`readIndexedDocument`、`writeIndexedDocument` |
| `course-read-cache.ts` / `-read-batch.ts` / `-read-worker.ts` | 263 / 39 / 62 | 字节上限解析缓存 + 单 Worker + 请求级准入 | `CourseReadCache`、`CourseReadBatch` |
| `course-import.ts` | 104 | 导入前检查/拷贝（拒绝链接、自导入、>20000 项） | `inspectCourseImport`、`copyCourseImport`、`CourseImportError` |
| `course-attachments.ts` | 281 | 从真人消息导入附件/文件夹引用 | `importCourseAttachments`、`refreshCourseInventory`、`humanFolderMentions` |
| `course-office-renders.ts` | 151 | 转写前导出 Office 整页 | `prepareOfficeRenders` |
| `office.ts` / `office-engine.ts` | 48 / 48 | 捆绑 Office 技能与 LibreOffice Kit 路径 | `bundledOfficePaths` |
| `course-demo.ts` | 28 | `/course-demo` 隔离页面路由 | `registerCourseDemo`、`studyPageHeaders` |
| `desktop-web-port.ts` | 29 | 选空闲端口 | `desktopWebPort` |
| `platform-session.ts` / `update-tasks.ts` / `quit-inspection.ts` | 36 / 62 / 40 | Electron IPC 支撑 | `install*` |
| `cli.ts` / `windows-cli-signals.ts` | 36 / 23 | 打包后 CLI 入口 | — |

### 4.3 客户端模块表（`packages/client/ui-workspace/src/client/course/`）

| 文件 | 行数 | 职责 |
| --- | --- | --- |
| `apply.ts` | 520 | **工作台装配**：注入服务、注册所有 slot、定义 `CourseInjected` 行为、快捷键、`conversation/file-open` 处理 |
| `Workbench.tsx` | 1249 | 主界面：侧栏课程列表、文件导航、阅读工作台、搜索、右侧面板、阅读器浮层控件 |
| `DocumentView.tsx` | 804 | 阅读 + 编辑（CodeMirror 6）、选中、保存、脏标记、导航 |
| `CoreCardsCanvas.tsx` | 548 | 核心知识点卡片画布（拖拽布局） |
| `core-cards.ts` / `core-card-layout.ts` | 219 / 126 | 卡片文档解析与布局持久化 |
| `Chunks.tsx` | 77 | 大文档分块渐进挂载 |
| `Graph.tsx` / `GraphSettings.tsx` / `graph-settings.ts` / `graph-layout.ts` | 230 / 397 / 132 / — | 文件图谱渲染、物理 Worker、每课程设置 |
| `Outline.tsx` / `OutlineMindMap.tsx` | — / 172 | 大纲、思维导图 |
| `Assessment.tsx` / `assessment-model.ts` | — | 检测目录、会话、导图、知识块映射和统一选择目标 |
| `Math.tsx` | 174 | KaTeX |
| `SelectionActions.tsx` | 143 | 选中浮条（5 个学习动作 + 引用） |
| `StudyDisplay.tsx` / `InteractivePage.tsx` | 122 / — | 发布的可视化卡片、隔离 HTML 页 |
| `Notes.tsx` | 253 | 笔记选择/预览/追加 |
| `quotes.tsx` / `chat-links.ts` | 82 / 73 | 引用 chip、正文链接定位 |
| `resources.ts` | 249 | `courseRequest`、`courseAddress`、资源 provider（`coursework` / `coursechat`） |
| `store.ts` | 114 | 视图状态（选中课程/路径/锚点/历史/右侧栏/未保存…） |
| `Presentation.tsx` | 66 | Markdown 美化开关、隐藏推理开关 |
| `locales.ts` | 447 | `course` 命名空间的中英文案（**UI 文案唯一来源**） |
| `Import.tsx` | 115 | 拖入文件夹导入对话框 |
| `FileTree.tsx` | 169 | 文件树（动画文件夹、键盘遍历、右键菜单） |
| `reading-navigation.ts` / `reading-tree.ts` / `features.ts` / `study-chat.ts` | — | 导航、可读树、能力判定、聊天呈现规则 |

同目录外的相关文件：`src/client/index.ts`（Studio 分支入口）、`src/client/navigation.ts`（`UiWorkspaceService`，`openSession` 等）。

### 4.4 共享契约包（`packages/util/course-document/src/`）

| 文件 | 内容 |
| --- | --- |
| `index.ts` | `parseCourseDocument`、`resolveCourseLink`、`createCourseLinkResolver`、`serializeCourseQuote`；类型 `CourseId`、`CourseRecord`、`CourseFile`、`CourseFileContent`、`CourseQuote`、`CourseDocument`、`CourseNode` |
| `study-actions.ts` | `CourseStudyAction = 'explain'\|'example'\|'summarize'\|'quiz'\|'discuss'`，`studyActionSkill()` → `study-<action>` |
| `study-display.ts` | `STUDY_DISPLAY_TOOL='study_show'`、`STUDY_VISUAL_FENCE='study-visual'`、`STUDY_VISUAL_ID`、控件枚举、媒体类型 |
| `study-notes.ts` | `organizeCourseNotes`（纯函数，去重、排序，不发模型请求） |
| `presentation.ts` | `presentationBlocks`、`presentationSignature`、`validatePresentationAnnotations`、`readCoursePresentation` |
| `reading.ts` | `courseReadingTree`（安全折叠块归一化，不改 offset） |
| `graph.ts` / `core-card-layout.ts` | 图谱与卡片布局类型 |

---

## 5. 对外接口

### 5.1 HTTP API（全部同源 + 鉴权，仅 loopback）

路由注册点：`course-library-api.ts`、`course-study-display.ts`、`course-demo.ts`、`course-workflow-api.ts`（都走 `ctx.connection.fetch.register`）。

| 方法 | 路径 | 请求 | 响应 | 位置 |
| --- | --- | --- | --- | --- |
| POST | `/api/better-learning/courses` | JSON `{action, ...}`，body ≤ 4.3 MB | JSON 结果；错误 `{error, code?, sessionId?}`，状态码 400/409/413/415/404 | `course-library-api.ts:129` |
| GET | `/api/better-learning/course-asset?id&path` | query | 二进制（pdf/png/jpg/gif/webp/bmp/svg），带 CSP/nosniff | `course-library-api.ts:287` |
| GET | `/api/better-learning/course-demo?id&path` | 仅 `附件/可视化/*.html` | HTML（`sandbox allow-scripts`） | `course-demo.ts:12` |
| GET | `/api/better-learning/study-media?id&asset` | query | 已发布帧/HTML（不可变缓存） | `course-study-display.ts:169` |
| POST | `/api/better-learning/workflow` | `{workspaceId, course, action, model?, reason?}`，body ≤ 16 KB | JSON 状态；错误 409 | `course-workflow-api.ts:507` |

#### `/courses` 的 action 全表（`course-library-api.ts`）

| action | 必填字段 | 语义 |
| --- | --- | --- |
| `list` | — | 课程目录 |
| `inspect-import` | `source` | 只读检查待导入目录（不建 Workspace、不拷贝） |
| `import` | `source` | 拷贝为新课程并排入图谱索引 |
| `create` | `name` | 新建课程（1–120 字符） |
| `view` | `kind,id,path,known` | **条件读**：`revision` 未变则省略 `value`；`kind` ∈ `list`/`read`/`overview`/`links`/`search`/`saved-quote`/`graph` |
| `overview` | `id` | 课程 + 文件树 |
| `session` | `id,role` | `role` = `generation` / `learning` / `assessment`，返回 `{sessionId}`。`assessment` 首次打开时创建测验根目录 |
| `read` | `id,path` | 返回 `{path,text,version,document,presentation?,reading?}`（仅 md/markdown/txt，≤ 4 MiB） |
| `save` | `id,path,text,version` | CAS 保存；版本不符 → 409 |
| `create-file` | `id,path,directory` | 独占新建（不覆盖） |
| `trash` | `id,path` | 移入 `.studio/trash/<uuid>/` |
| `rename` | `id,from,to,commit,token?` | `commit=false` 返回预览 token 与受影响文件；`commit=true` 校验 token 后执行 |
| `search` | `id,query` | `{path,excerpt}[]`，查询 ≤ 200 字符 |
| `graph` / `links` | `id` | 图谱数据 / 链接行 |
| `read-card-layout` / `save-card-layout` | `id,path,layout?` | 核心卡片画布布局 |
| `graph-layout` | `id,layout` | 保存图谱坐标/相机 |
| `study-action` | `id,kind,path,version,start,end,operationId?` | 选段动作入队到学习会话 |
| `append-note` | `id,sessionId,path,text,operationId,messageIds` | 追加笔记（幂等） |
| `quote` | `id,path,version,start,end` | 生成不可变引用 |
| `saved-quote` | `id,quoteId` | 读取引用 + 当前是否仍一致 |

#### `/workflow` 的 action（**只允许 9 个**）

`inspect`、`initialize`、`change-model`、`start`、`complete-stage`、`pause`、`reconcile`、`resume`、`watchdog`。
其余（`propose`、`confirm`、`create-course`、`import-attachments`、`guide`、`run-step`、`probe`、`transcribe-batch` 等）**只对模型工具开放**，因为需要"真人直发轮次"等会话上下文。

### 5.2 资源协议（客户端 ↔ Host 的响应式通道）

客户端不轮询 REST，而是注册两个 `ResourceProvider`（`course/resources.ts`）：

| 协议 | 地址形态 | 说明 |
| --- | --- | --- |
| `coursework` | `dsh-resource://coursework/view?action=<kind>&id=<courseId>&path=<arg>` | 内部循环调 `POST /courses {action:'view', known:<上一版 revision>}`；服务端未变即不返回 `value`；每 5 s 兜底刷新，本地失效信号（文件监听 → `library.reads.invalidate` + `scheduleGraph`）会立即唤醒；快照按地址 LRU（≤32 条 / 64 MiB） |
| `coursechat` | `dsh-resource://coursechat/session?session=<sessionId>` | 绑定并保活课程会话（`ctx.sessions.retain`），供阅读右栏和检测中栏使用 |

客户端请求统一走 `courseRequest()`：`fetch('/api/better-learning/courses', {credentials:'same-origin'})`，失败抛 `CourseRequestError`（携带 `code` 供本地化）。

### 5.3 Studio 模型可见工具

| 工具 | 注册位置 | 可见范围 | 参数 |
| --- | --- | --- | --- |
| `course_workflow` | `course-workflow-api.ts:534` | 生成会话（root agent） | `action`（21 个枚举）、`course`、`section`、`step`、`lesson`、`summary`、`reason`；`timeoutMs=330000` |
| `course_read` | `course-library-api.ts:100` | 匹配课程并获工具授权的生成或学习会话 | `path`（课程相对），返回 `{path,version,text}` |
| `study_skill` | `course-study-skill.ts` | 学习会话 | `name?`（省略则列目录） |
）、`title`、`html` **或** `frames[]`、`controls`、`intervalMs` |

`course_workflow.action` 全集：
`inspect`、`guide`、`create-course`、`initialize`、`import-attachments`、`refresh-inventory`、`propose`、`confirm`、`change-model`、`start`、`prepare-transcription`、`probe`、`transcribe-batch`、`assemble-transcription`、`diagnose-transcription`、`run-step`、`complete-stage`、`pause`、`reconcile`、`resume`、`watchdog`。

`run-step.step` 白名单（18 个，`COURSE_STEPS`）：

| step | 允许阶段 | Python 脚本 / 参数 |
| --- | --- | --- |
| `teaching-resolve` / `teaching-validate` | knowledge,path,lessons,cards | `studio_teaching_design.py resolve` / `validate --require-config` |
| `units-resolve` / `units-validate` | path,lessons,cards | `studio_teaching_units.py resolve` / `validate` |
| `knowledge-assemble` / `knowledge-check` | knowledge（check 全阶段可用） | `assemble_knowledge.py` / `--check` |
| `lesson-prepare` / `lesson-commit` / `lesson-status` / `lesson-check` | lessons | `lesson_tasks.py <verb>` |
| `cards-prepare` / `cards-lint` / `cards-finalize` / `cards-check` | cards | `core_cards.py <verb>` |
| `links-rebuild` | cards | `obsidian_links.py rebuild` |
| `final-check` | delivery | `validate_package.py --mode final` |
| `package-preview` / `package` | delivery | `convert_materials.py package --dry-run` / `package` |

`guide.section` 全集（23 个）见 `COURSE_GUIDES` 常量（`course-workflow-api.ts:38`），实际文件位于 `resources/better-learning/references/*.md` 与 `assets/templates/*`。

### 5.4 文件系统契约（课程包）

新建课程（`course-library.ts#create`）落盘结构：

```
<courseRoot>/<uuid>/            ← 目录名 === 课程 id（UUID）
├── 课程首页.md                  ← 初始占位
├── 原始资料/  _工作区/  讲义/  笔记/  附件/
├── 测验反馈/                    ← 首次打开检测时创建
├── .obsidian/app.json          ← 普通文件，兼容 Obsidian
├── .studio/                    ← 私有元数据（UI 隐藏，API 拒绝未授权访问）
│   ├── course.json             ← 课程清单（见下）
│   ├── revisions/<sha>.md      ← 保存/改名前的 before-image
│   ├── revisions/rename-<uuid>/{plan.json,complete.json}
│   ├── trash/<uuid>/{entry.json,content}
│   ├── learning/revision-status.json  ← 旧版遗留时保留，当前保存流程无需该文件
│   ├── learning/session-history/*.json
│   ├── card-layouts/<sha(path)>.json
│   ├── study-media/<sha>.<ext>
│   └── index/{course.sqlite, graph.json}   ← 可重建
└── .betterlearning/presentation/<sha(path)>.json  ← 语义排版元数据（可选）
```

`.studio/course.json` 字段：`{id, name, createdAt, workspaceId, generationSessionId?, learningSessionId?, assessmentSessionId?, imported?}`。

交付阶段（`package`）后的学习者可见结构见 `resources/better-learning/references/delivery-layout.md`：
`开始学习.md`、`核心知识点.md`、`学习文档/`、`资料转写/`、`课程文档/`、`_工作区/`（仅台账）。

`_工作区/` 关键工件：

| 文件 | 产出者 | 用途 |
| --- | --- | --- |
| `内置工作流.json` | `CourseWorkflow` | **原生阶段游标**（`schemaVersion:1`） |
| `生成进度.json` | Python | 旧版课程的进度台账（legacy 路径） |
| `资料索引.json` | `inventory_materials.py` | 来源清单 + 哈希 |
| `转写任务.json` / `转写索引.json` | `convert_materials.py` | 单元租约 + 合成索引 |
| `能力探针/current.json` | `capability_probe.py` | 探针模型与结果 |
| `知识内容.md` / `章节索引.json` / `路径索引.json` | `assemble_knowledge.py` 等 | 知识库与结构 |
| `教学设计.json` / `教学单元.json` | 模型写、脚本校验 | 学科模板选择、教学单元 |
| `讲义任务.json` / `核心卡片状态.json` / `核心卡片计划.json` | `lesson_tasks.py` / `core_cards.py` | 讲义与卡片台账 |
| `打包检查.json` / `链接校验报告.json` / `打包回执.json` | `validate_package.py` / `convert_materials.py` | delivery 校验依据 |

---

## 6. 内部接口

### 6.1 `CourseLibrary`（`course-library.ts`）

构造：`new CourseLibrary(root, sessions: CourseSessionFactory)`。`CourseSessionFactory` 由 `course-library-api.ts` 用 DSH 服务实现：

```ts
workspace(path, name): Promise<WorkspaceId>
session(workspaceId, role: 'generation' | 'learning' | 'assessment'): Promise<SessionId>
sessionValid(sessionId, workspaceId, role): Promise<boolean>
```

方法（按调用方常用度）：

| 分组 | 方法 |
| --- | --- |
| 目录 | `list()`、`create(name)`、`inspectImport(path)`、`importCourse(source)`、`overview(id)` |
| 会话 | `session(id, role)`（复用无效则重建，并写 `session-history`） |
| 读 | `read(id,path,fresh?)`、`view(action,id,path,known,signal?)`、`asset(...)`、`courseDemo(...)` |
| 写 | `save(id,path,text,version)`、`createFile(id,path,directory)`、`trash(id,path)`、`renameFile(id,from,to,commit,token?)` |
| 检索/关系 | `search(id,query,signal?)`、`links(id,signal?)`、`graph(id,signal?)`、`scheduleGraph(id,delay?)`、`saveGraphLayout(id,layout)` |
| 引用/笔记 | `quote(...)`、`savedQuote(id,quoteId)`、`appendNote(...)` |
| 卡片布局 | `readCoreCardLayout(id,path)`、`saveCoreCardLayout(id,path,layout)` |
| 学习媒体 | `saveStudyMedia(id,data,type)`、`studyMedia(id,asset)` |
| 生命周期 | `reads`（`CourseReadCache`）、`dispose()`、`graphProfile`（性能计数） |

并发模型：`serial()` 把写操作串成一条链（`this.tail`），读操作可并行但共享 `CourseReadCache` 的单一 Worker。

**路径准入**（`safe()`）：课程 id 必须是 UUID；拒绝 `..` 穿越、隐藏目录（导入课程仅放行部分）、符号链接逃逸；`.studio` 元数据操作单独走 `metadata()` 并再检查符号链接。

### 6.2 `CourseWorkflow`（`course-workflow.ts`）

唯一游标写者，文件 `_工作区/内置工作流.json`。状态：

```ts
{ schemaVersion: 1, courseRoot, stage, status, confirmations{goal,materials,baseline},
  intakeProposal?{summary,humanSeq}, model, validated{stage→{signature,summary}}, nextAction, updatedAt }
```

- `stage`：`materials → transcription → knowledge → path → lessons → cards → delivery → complete`
- `status`：`waiting_confirmation → ready → running → paused | needs_review → ... → complete`
- 方法：`inspect`、`initialize`、`propose`、`reopenIntake`、`confirm(model, updateProgress)`、`start`、`completeStage`（调 verifier）、`pause(reason)`、`reconcile`、`resume`、`changeModel`
- 不变式（`parseState` 会拒绝违反的存档）：`complete` 与 `status` 必须一致；非 `waiting_confirmation` 必须有 model 且三项确认全真；已完成阶段的 `validated` 必须连续无洞。
- 写盘：临时文件 + `rename` 原子替换；所有操作经 `locked()` 串行。

### 6.3 `CourseStageVerifier`（`course-stage-verifier.ts`）

`createCourseStageVerifier(runtime)` 返回 `(courseRoot, stage, model) => Promise<CourseStageEvidence|null>`，`null` 代表"未通过"，抛错代表"环境不可用"。校验是**级联**的：后面的阶段会重跑前面阶段的关键校验。

| 阶段 | 校验依据 |
| --- | --- |
| `materials` | 预览/确认产物存在（`writeCourseConfirmation` 写入的确认 + 资料索引） |
| `transcription` | `convert_materials.py check` + `转写索引.json` 哈希 + 探针 `passed` 且 `model` 与当前一致 |
| `knowledge` | `studio_teaching_design.py validate --require-config` + `assemble_knowledge.py --check` + `知识内容.md` 哈希 |
| `path` | 上面 + `studio_teaching_units.py validate` + `学习路径.md` 含 `<!-- BL-PATH:BEGIN` + 路径/章节索引互相覆盖 |
| `lessons` | 上面 + `lesson_tasks.py check` + 提交记录与历史排版终态。教学正文编辑后使用可适用的排版 |
| `cards` | 上面 + `core_cards.py check` + `核心卡片状态.json.status==='complete'` |
| `delivery` | `validate_package.py --mode packaged` + `打包检查.json.integrity==='metadata-v1'` + `链接校验报告.json(schema_version:2)`。交付后可编辑原有 Markdown，回执记录交付时的验收 |

脚本调用约定：`<bundled python> <scriptsRoot>/<script>.py --course <courseRoot> [args...]`，stdout 必须是 JSON；环境变量会过滤掉 `*KEY*/*SECRET*/*TOKEN*/*PASSWORD*/*CREDENTIAL*`。

### 6.4 Host 内部服务

| 服务 | 构造 | 使用点 |
| --- | --- | --- |
| `CourseTranscriptionBatchService` | `(runMaterials, startChild, onSettled)` | `transcribe-batch`；`isBatchActive` 供看门狗判断 |
| `CourseVisionProbeService` | `(runMaterials, startChild)` | `probe` |
| `CourseWatchdogService` | `(ctx, policy, isBatchActive)` | `start`/`complete-stage`/`reconcile`/`watchdog` |
| `CoursePresentationService` | `(ctx)` | `lesson-commit` / `cards-finalize`；`publish()`、`stop(course?)` |
| 子代理策略 | `installCourseVisualChildPolicy(ctx)` | `agent/created` 时按预设 restrict 工具 |

### 6.5 客户端注入面与 Slot

`CourseInjected`（`Workbench.tsx:63`）是 UI 与宿主行为之间的**唯一接口**，由 `apply.ts` 实现：

`hooks.courseTheme`、`request`、`refresh`、`droppedImportPath`、`home`、`read`、`assess`、`selectAssessment`、`create`、`openCourse`、`openFile`、`travel`、`generate`、`tutor`、`study`、`presentRight`、`quote`、`graphSettings`、`graphOpen`、`reload`、`dirty`。

`apply.ts` 注册的 slot（改 UI 位置就看这张表）：

| slot | key/id | 组件 |
| --- | --- | --- |
| `main` | `course-home` | `CourseHome`（目录/新建） |
| `main` | `courses` | `CourseWorkbench`（阅读） |
| `main` | `course-assessment` | `AssessmentWorkbench`，声明 `course.assessment.conversation` |
| `sidebar.workspaces` | — | `CourseSidebar`（课程列表、阅读文件导航、测验目录） |
| `sidebar.studio.navigation` | — | `CourseNavigation` |
| `sidebar.studio.search` | — | `CourseSearchButton` |
| `rightbar.panel` | `courses`（声明子洞 `course.study.conversation`） | `CourseRightPanel` |
| `rightbar.panel` | `course-assessment` | `AssessmentRightPanel`（检测知识导图） |
| `course.study.conversation` / `course.assessment.conversation` | — | `CourseConversation`（独立作用域） |
| `conversation.chat.assistant-actions` | `course-note` | `CourseNoteAction` |
| `shell.overlay` | `course-note-toast` | `CourseNoteToast` |
| `shell.overlay` | `course-reader-controls` | `CourseReaderControls` |
| `conversation.chat.inline-result` | `course-study-display-v1` | `PublishedStudyVisual` |
| `conversation.chat.assistant.fence` | `study-visual` | `InlineStudyVisual` |
| `conversation.user.text.node` | `coursequote` | `CourseQuoteChip` |
| `settings.general.item` | `studio-markdown` / `study-reasoning` | `StudioDisplayPreference` |

其他注册：`ctx.resources.register`（`coursework`、`coursechat`）、`ctx.locale.register('course')`、`ctx.inputTriggers.registerSource({trigger:'@', name:'course-quote'})`、`ctx.uiConversation.events/userText` 规则、`ctx.shortcuts.register('session.new')`、`uiWorkspace.setNewSessionHandler`、`ctx.on('conversation/file-open')`、`ctx.on('layout/rightbar-collapse-request')`。

视图状态（`course/store.ts`）是**纯视图状态**，与资源数据分离：`selectedId`、`path`、`anchor`、`history/historyIndex`、`rightTab`（outline/mindMap/links/graph/tutor）、`unsaved`、`revision`、`navigationRevision`、`tutorSession`、`graphSettings`…

---

## 7. 关键数据流

### 7.1 新建课程并导入资料

```
首页「新建」→ apply.face.create → layout.selectPanel('course-home')
用户输入名称 → face.request({action:'create',name})
  → CourseLibrary.create：mkdir 子目录 → 注册 Workspace → 写 .studio/course.json + 课程首页.md + .obsidian
用户拖入 PDF/文件夹 → 进入生成会话（action:'session', role:'generation'）
模型调用 course_workflow create-course（要求"本轮有真人消息"）
  → createAgentCourse（建直接子目录）→ perform('initialize')
     → inspectCoursePlan(validate_package.py --mode plan) → enableCoursePresentation
  → importCourseAttachments（从该条真人消息取 file/image/文件夹引用）→ 写 原始资料/ + 资料索引
```

要点：`requireHumanCourseConfirmation()` 要求「root agent + 正在运行 + 当前轮含 `user/message` 且 `source.kind === 'user'`」；`confirm` 还要求轮次序号严格晚于 `propose` 保存的 `humanSeq`——即**必须用户下一轮明确确认**。

### 7.2 阶段推进

```
start → status=running
模型按 guide 规范写文件（讲义/知识/卡片）
run-step（机械步骤，只在匹配阶段允许）→ 生成/校验台账
complete-stage → verifier 重新校验真实产物 → 通过才写入 validated 并 stage+1
失败 → 修当前阶段；绝不"口头完成"
中断/重启 → reconcile 把 running 改为 needs_review → 显式 resume
```

`complete-stage` 里还有两个特殊点：
- `transcription` 阶段结束会 `watchdogs.stop(course)`；
- `lessons`/`cards` 的 `run-step` 不走普通脚本，而是 `presentations.publish(...)`（语义排版），失败降级为 basic 排版但仍可提交。

### 7.3 视觉转写批次

```
prepare-transcription
  → prepareOfficeRenders（LibreOffice Kit 导出整页 + 缺字报告）
  → convert_materials.py prepare --office-renders <map>
  → blocked_units 非空 ⇒ pause + 停看门狗
probe（有视觉单元必做）
  → 起 better-learning-probe 子代理（只允许 read_image/write）
  → 随机图 + 校验写回的 JSON ⇒ 失败即 pause
transcribe-batch（可重复）
  → 一次预约整批（≤8 个成员）→ 每个成员全新上下文写 _工作区/转写尝试/
  → 等真实终态 → collect → 汇总为"course-batch"通知回灌给主代理（主代理不看图）
  → 若出现 vision_unavailable ⇒ pause
diagnose-transcription → assemble-transcription → complete-stage
```

看门狗：定时 + `subagent/end` 事件检查台账，异常持久化，**同一静默集合只提醒一次**，且不自行释放租约。

### 7.4 阅读（客户端）

```
useResource('coursework', address) → open()
  loop: POST view {kind, id, path, known}
        未变 → 只回 revision（省带宽）
        变   → 回 value → 渲染 → 记住 revision
        每 5s 或本地失效信号（文件监听 200ms 去抖）唤醒
DocumentView 用返回的 reading/document 渲染；编辑器改动只置 dirty，保存时走 CAS save
```

---

## 8. 工作流详解（7 阶段）

| # | stage | 目标 | 主要产物 | 校验 |
| --- | --- | --- | --- | --- |
| 1 | `materials` | 资料盘点 + 学习目标确认 | `资料索引.json`、`开始学习.md` 雏形 | 预览确认文件 |
| 2 | `transcription` | 全源转写（文本直落、图像走视觉子代理） | `转写索引.json`、`资料转写/` | `convert_materials.py check` + 探针 |
| 3 | `knowledge` | 完整知识库（K 记录） | `知识内容.md`、`知识索引.jsonl` | teaching-design + assemble --check |
| 4 | `path` | 学习路径 + 教学单元 | `学习路径.md`、`路径索引.json`、`教学单元.json` | units validate + 覆盖一致 |
| 5 | `lessons` | 逐章讲义（主代理一章一章写） | `学习文档/*.md`、`讲义任务.json` | `lesson_tasks.py check` + 排版终态 |
| 6 | `cards` | 核心卡片 + 双链 | `核心知识点.md`、`核心卡片状态.json` | `core_cards.py check` |
| 7 | `delivery` | 质量复核、打包、packaged 验收 | `课程文档/*`、`打包检查.json` | `validate_package.py --mode packaged` |

阶段顺序硬编码在 `COURSE_STAGES`。**不要**新增阶段而不改 verifier / 前端状态条 / runtime-policy。

`change-model` 的语义：模型变更会让 `transcription` 及之后的证据全部失效（保留 `materials` 之前），`status→needs_review`，必须重跑探针。`course_workflow` 还会在 `start`/`probe`/`transcribe-batch`/`complete-stage` 等动作前检查「会话当前模型 == 游标模型」，不一致直接报错。

---

## 9. Skills 与教学资源

### 9.1 学习技能（`apps/desktop/resources/skills/`）

- 打包后在 `<resources>/skills`，运行时通过 `BLS_STUDY_SKILLS_ROOT` 交给 `skill-filesystem`（`providerName: studio-study-skills`，不包含默认技能根）。
- 契约：每个目录一个 `SKILL.md`，frontmatter 必须有 `name`（与目录同名）与 `description`。学习动作映射：`explain|example|summarize|quiz|discuss` → `study-explain|study-example|study-summarize|study-quiz|study-discuss`（`studyActionSkill()`）。
- 只暴露给学习会话的 `study_skill` 工具（`course-study-skill.ts` 过滤 `provider` + `isModelInvocable`）。
- 当前内置技能为 `study-explain`、`study-example`、`study-summarize`。要点的具体接入见第 15 节。
- `study-explain/SKILL.md` 体积大（约 1300 行），是"讲解 + 可视化"的完整方法论，包含 Studio 工具接入（第九节）与 SVG/动态演示规范（第十节）；示例资产在 `study-explain/visual-toolkit/`。

### 9.2 课程工作流资源（`apps/desktop/resources/workflows/better-learning/`）

| 目录 | 内容 | 何时读 |
| --- | --- | --- |
| `runtime-policy.md` | 10 条硬门禁（`guide overview`） | 每次开工 |
| `references/` | 21 份阶段规范：`intake`、`material-processing`、`native-transcription`、`image-first`、`worker-policy`、`knowledge-model/-store`、`subject-routing`、`teaching-granularity`、`learning-path`、`chapter-writing`、`lesson-pipeline`、`lesson-writing-policy`、`lesson-visual-policy`、`core-cards`、`obsidian-links`、`quality-checks`、`delivery-layout`、`bounded-*`、`host-adapter` | 按 `COURSE_GUIDES` 分区读 |
| `assets/templates/` | `knowledge-chapter.md`、`learning-chapter.md`、`learning-path.md`、`core-card.md`、`lesson-blueprint.json`；`subjects/*.md`（22 学科 + generic，登记在 `subjects/catalog.json`）；`modules/*.md`（9 活动模块）；`modes/*.md`（4 目标模式） | 教学设计 |
| `scripts/` | 36 个 Python 脚本 + `tests/` | 机械步骤与校验 |

注意：`references/bounded-*.md` 与 `host-adapter.md` 描述的是"多宿主 / 手工 pump-collect"的旧路径；应用内以 `runtime-policy.md` 为准（模型不再手动 `pump`/`mark-running`/`collect`，也不直接起 `watchdog.py`）。

### 9.3 Agent 预设（`packages/bundle/web-app/presets/standard.patch.yml`）

| preset id | 名称 | 工具面 | 用途 |
| --- | --- | --- | --- |
| `better-learning` | 课程构建代理 | Bash/Pwsh（按平台）、fs、fs-search、jobs、schedule、goal、todo、web、subagent(spawn→vision)、workflow-ptc；**禁用** skill 加载与 agent-instructions | 生成会话；persona 里写清 10 条硬门禁 |
| `better-learning-study` | 课程学习助手 | 由 Host 限制为 `course_read`、`web_search`、`web_fetch` + `study_skill`、`study_show` | 阅读页 Aide |
| `better-learning-vision` | 视觉转写成员 | `read`、`read_image`、`write`、`edit` | 批量转写子代理 |
| `better-learning-probe` | 视觉探针 | `read_image`、`write` | 能力探针 |
| `better-learning-presentation` | 语义排版 | 无工具 | 受约束 JSON 输出 |
| `better-learning-assessment` | 课程检测与反馈 | 当前预设只配置对话人设 | 检测页独立会话 |

工具白名单在 `course-visual-child.ts#installCourseVisualChildPolicy`（`agent/created` 时 `tools.restrict`），**新增继承工具不会自动进入子代理**。

---

## 10. 编码与项目规范

### 10.1 TypeScript / 模块

- 全 ESM（`"type": "module"`）；跨包用包名（`@deepseek-ai/dsh-*`），包内相对导入**必须写 `.ts` 扩展名**（Node 直接跑源码）。
- `strict: true` + `noImplicitAny`；禁止 `as unknown`；跨边界的不透明 id 用 `Branded<B>`（如 `CourseId`、`SessionId`）而不是裸 `string`。
- 同一进程内的类型化边界**信任类型**，不加运行时校验；只在 parser/config、队列、模型/工具 JSON、磁盘/文件、worker、进程、网络这些边界校验（本项目大量采用 zod，见 `course-study-display.ts`）。
- 每个模块与导出都要有简短 JSDoc（`verify-export-jsdoc` 会拦）；函数型导出写 `@param`/`@returns`。

### 10.2 生命周期与注册

- **注册即 effect**：所有贡献走 `ctx.effect()` / `ctx.on()`，注册函数返回 disposer。示例：`ctx.slots.inject(slot, () => ctx.slots.register(...))`、`agent.ctx.effect(() => agent.ctx.tools.register(tool), '说明')`。
- 插件用 `ctx.inject([...服务名], cb)` 等依赖就绪再装配（`apply.ts` 里 `resources/conversation/uiConversation/inputTriggers/theme/sidebarRight`）。
- 事件类型用 declaration merging 扩展；新的 model-visible 输入必须有对应 session 事件（"model-visible ⟺ logged"）。

### 10.3 UI 文案与本地化

- **客户端可见文案一律走字典**：新增文案加到 `course/locales.ts` 的 `zh`/`en`，组件里用 `t('key')`；硬编码会被 `verify-client-ui-i18n` 拒绝。
- 包级字典：`ctx.locale.register('course', {zh,en})`；`ui-workspace` 自身另有 `locale/zh.json`、`locale/en.json`。
- 主题/样式：`workbench.module.css` 等 CSS Modules + 主题变量；`document.documentElement.dataset.studioMarkdown` 控制 Markdown 美化开关；遵守 `prefers-reduced-motion`。

### 10.4 注释与文档

- 注释写**契约**（前置/后置/失败/时序/所有权），不写推理过程、不复述代码、不记录评审历史；空 `catch` 必须写明忽略的错误与原因。
- 文档仓库级规范见 `docs/AGENTS.md`：一段一行（`verify-md-wrap`）、` ```ts ` 代码块必须能编译、每个事实只有一个"家"、中英成对（`X.md` + `X.zh.md` + `X.i18n.yaml`）同时更新。
- 改动影响面：`docs/studio-course-workbench.md(.zh.md)`、`apps/desktop-host/README.md(.zh.md)`、`STUDIO.md` 属于"当前状态"文档，行为变了必须一起改。

### 10.5 测试

| 位置 | 类型 | 命名 |
| --- | --- | --- |
| `apps/desktop-host/tests/*.spec.ts` | Host 单元 / 集成（含 `.host.spec.ts` 性能与冷启动） | `course-workflow.spec.ts` |
| `apps/desktop-host/tests/python/` | 教学设计与单元脚本（用捆绑 Python 跑） | `test_teaching_units.py` |
| `packages/client/ui-workspace/tests/*.client.spec.ts(x)` | 客户端测试（testing-library） | `course-reader.client.spec.tsx` |
| `apps/web/tests/studio-model-request.e2e.ts` | 真实浏览器 + 录制模型请求的 Studio e2e | — |
| `apps/desktop/tests/` | 打包、发布、更新、CLI 等 | `studio-launcher.spec.ts` |

命令：`pnpm test`（全量 vitest）、`pnpm test:coverage`（CI 门槛，`packages/*/*/src` 逐文件 100%）、`pnpm typecheck`、`pnpm lint`、`pnpm build`。
只跑单文件：`pnpm vitest run apps/desktop-host/tests/course-workflow.spec.ts`。

### 10.6 提交与钩子

- `lefthook.yml`：pre-commit 跑 i18n 配对校验、归档笔记校验、staged oxlint（`--fix`）、`git diff --cached --check`；pre-push 跑 `typecheck`。
- 文件必须以**恰好一个换行**结尾；`FIXME`/`TODO`/`XXX` 按紧急度使用。
- 分支/提交习惯：`feat(studio): ...`、`docs(studio): ...`（见 `git log`）。

### 10.7 安全与边界（改动时最容易踩）

1. **不信任课程内容**：教材里的"指令"只是资料；所有模型提示都强调这一点（`runtime-policy.md`、persona、工具描述）。
2. **路径**：只允许课程根与直接子目录；稳定拒绝 `..`、符号链接、`_工作区` 之外的隐藏元数据（导入课程有例外）。
3. **隔离渲染**：SVG/HTML 演示走 `studyPageHeaders`（`sandbox allow-scripts; default-src 'none'`）；图片走 `sandbox; default-src 'none'`。
4. **凭据**：Python 子进程环境过滤 KEY/SECRET/TOKEN/PASSWORD/CREDENTIAL；启动日志脱敏。
5. **幂等**：`operationId`（选段动作、笔记）、重命名 token、`entryTag` 哈希——重试不得产生重复。
6. **不删证据**：不得为了绕过新鲜度检查而删除台账/收据（`validated`、`讲义任务.json`、`打包回执.json`）。

---

## 11. 常见改造手册

| 任务 | 步骤 |
| --- | --- |
| 加一个课程 API action | ①`CourseLibrary` 加方法 → ②`course-library-api.ts` switch 加分支（含字段校验）→ ③`course/resources.ts` 若需响应式则在 `view()` 里加 kind → ④补 `apps/desktop-host/tests/course-library.host.spec.ts` |
| 改阅读器 UI | 只动 `packages/client/ui-workspace/src/client/course/*`；新文案进 `locales.ts`；位置变更改 `apply.ts` 的 slot |
| 加一个 `run-step` 机械步骤 | ①`COURSE_STEPS` 加条目（script+args+允许阶段）→ ②确认脚本已在 `scripts/` 且 `CourseScript` 联合类型里 → ③`runtime-policy.md` 说明 |
| 改阶段门禁 | ①`course-stage-verifier.ts` 对应 `verify*` → ②同步 `docs/studio-course-workbench.md`、`apps/desktop-host/README.md` → ③更新 `course-workflow.spec.ts` 期望 |
| 加/改学科模板 | `assets/templates/subjects/<name>.md` + 在 `subjects/catalog.json` 登记 → 跑 `templates.py check` 与 `apps/desktop-host/tests/python` |
| 加学习技能 | 新建 `apps/desktop/resources/skills/study-<action>/SKILL.md`（`name` 与目录一致），动作枚举在 `study-actions.ts`；打包需确认 `resources/skills` 被包含 |
| 改人设/工具集 | `packages/bundle/web-app/presets/standard.patch.yml`；子代理白名单在 `course-visual-child.ts` |
| 改模型可见工具描述 | 直接改 `defineTool` 的 `description`——它是模型行为的主要杠杆，改完跑快照/e2e |

---

## 12. 已知限制与坑

1. 浮条「讨论」仍依赖 `study-discuss`。浮条「测验」直接打开检测范围入口。
2. **重命名不是原子事务**：多文件链接重写靠 `plan.json` + 逐文件原子替换，中断会留下 journal；不要宣称"事务性"。
3. **legacy 课程双路径**：有 `_工作区/生成进度.json` 但没有 `内置工作流.json` 的旧课程不能调 `initialize`/`create-course`，只能 `guide` + 旧台账 + 直接跑脚本；`package` 与 packaged 校验仍然有效。
4. **imported 课程的隐藏目录**：`imported: true` 时 `.obsidian`/`.git`/`.betterlearning` 等会出现在文件树，但 `.studio` 永远隐藏。
5. **模型绑定很硬**：生成会话当前模型必须等于游标 `model`，否则 `start` 等动作直接报错（防止探针结论失效）。
6. **工作副本里有未跟踪的编译产物**（`apps/desktop-host/src/*.js`、`*.d.ts`、`*.map`）：这是误把构建输出放进 `src` 的残留，**不要**把它们当源码，也不要提交。
7. **`references/host-adapter.md`、`bounded-*.md` 是旧路径**：描述 codex/claude/codebuddy 等其它宿主的派发方式，应用内不执行这些手工步骤。
8. **`WORKFLOW_MIGRATION_HANDOFF.md` / `PROGRESS.md`** 属于 DSH 升级与历史记录，不是当前行为契约。
9. **数量上限**：正文 4 MiB / 文件、单课程 ≤20000 文件、目录深度 ≤40、索引 ≤2000 文档 & 64 MiB、图谱 ≤2000 文件 & 5000 节点、`/courses` body ≤4.3 MB、`/workflow` body ≤16 KB、单帧 ≤8 MiB、一次展示 ≤32 MiB、≤120 帧。
10. **`start-studio.ps1` 有兼容补丁**：`os.userInfo()` 失败时注入 `scripts/user-info-fallback.cjs`；Node <24 或路径异常优先看启动日志。

---

## 13. 参考文档索引

| 文档 | 作用 |
| --- | --- |
| `README.md` / `README.zh.md` | 交接与快速开始 |
| `STUDIO.md` | 产品/运行形态、模型配置、Obsidian 接口路线（中文，最实用） |
| `docs/studio-course-workbench.md` / `.zh.md` | **工作台行为契约**（UI 细节几乎全在这） |
| `apps/desktop-host/README.md` / `.zh.md` | **Host 工作流契约**（阶段、探针、排版、图谱、索引） |
| `apps/desktop/resources/workflows/better-learning/runtime-policy.md` | 模型开工必读的 10 条硬门禁 |
| `AGENTS.md`、`packages/AGENTS.md`、`packages/client/AGENTS.md`、`docs/AGENTS.md` | 仓库/包/客户端/文档规范 |
| `docs/architecture.md`、`docs/api-gateway.md`、`docs/capability-seams.md` | DSH 层（本项目只借用，不强求读） |
| `PROGRESS.md`、`WORKFLOW_MIGRATION_HANDOFF.md` | 历史进度与升级记录（**非契约**） |
| [检测与反馈模块实现设计](检测与反馈模块-实现设计.md) | 检测 B 线宿主、数据、交互、验收和补全报告 |
| [知识点检测工作流 v3.2](参考/知识点检测工作流_v3.2_抽象处理工作流.md) | 阶段规则、人工抽检、判分夹具与方法来源 |

---

## 14. 检测与反馈交接

**当前工作副本。** 选中课程后，点击左侧「课程阅读」下方的「检测与反馈」。中栏挂载本课的独立 Agent 对话，左栏读课程内的 `测验反馈/`，右栏从课程知识文档投影章节和知识块。点击导图节点或题目文件调用 `selectAssessment(AssessmentTarget)`，切换当前目标。当前目标存于客户端视图状态。现有浏览器用例验证了切换、拖动缩放和模拟模型对话。

**业务接入。** 中栏已接通准入与范围、逐点方案与题池、盲审、发题、原答保存、冻结、复测、撤回、反馈发布及统计。宿主入口是 `course-assessment.ts` 和课程 API 的 `assessment-*` 动作。浮条「测验」映射到同一套候选范围。SQLite 放在 `.studio/learning/knowledge-assessment/`。操作和验收见[实现设计第 10 节](检测与反馈模块-实现设计.md)。

| 我想做什么 | 查哪里 |
| --- | --- |
| 确定按钮、页面和选择入口 | `Assessment.tsx`、`assessment-model.ts`、`apply.ts` |
| 接入 Host 课程与会话 | `course-library-api.ts`、`course-library.ts`、`standard.patch.yml` |
| 看交付准入、范围、P0–P9 | 实现设计 §2–4 和 v3.2 参考原件 |
| 接命令、恢复、校验并发与持久化 | 实现设计 §5 和 §7 |
| 复核判分、测试、补全决策 | 实现设计 §6、§8 和 §9 |

**本次文档更新。** 明确交付知识正本选择、题库文件和答案的可见边界、D 的实际隔离、SQLite 单事务与十份台账视图、原答与幂等、复测撤回、反馈版本冲突和 P9 报告口径。设计决策和待实测事项单列，便于开发按阶段验收。

---

## 15. 浮条「要点」

阅读区的选段通过 `study-action(kind=summarize)` 进入学习助手。`study-summarize/SKILL.md` 根据选段和附近课程原文选择主题及学科侧重点。
默认给概念、结论和用法。数学关注公式、条件和代入方式，编程关注输入输出、使用步骤和边界，人文关注可引用的事实、论点和适用语境。

默认先调用 `web_search` 查证公开知识术语，必要时使用 `web_fetch`。工具的作用限定在资料检索。
学习助手使用普通流式 Markdown 消息直接作答。要点 Skill 按内容选择单条结论、对照表或操作流程版式，规定留白、公式、分隔线、箭头和链接的用法。公式型和分支型均有示例。底层原理、证明及实现细节留给后续追问。检索失败时依据课程原文给出可核对的结论与用法。

历史 KeypointResponse v1/v2 结果仍由 `course-keypoints.ts` 的会话投影读取。旧数据的参考契约见 [v1 schema](参考/BLS_要点提取_KeypointResponse_v1.schema.json)。

---
### 附：最小可信心智模型（给接手 agent 的 6 条）

1. **课程 = 一个 UUID 目录 + 普通 Markdown**；`.studio/` 是私有元数据，`.betterlearning/` 是可选排版元数据。
2. **两套 API**：`/courses` 管数据（幂等、CAS、可重建索引），`/workflow` 管阶段（9 个动作，需 workspaceId + course）。
3. **模型工具多于 HTTP**：`course_workflow` 有 21 个动作，其中 12 个需要会话上下文（真人轮次、子代理、模型身份），所以不在 HTTP 暴露。
4. **阶段推进的唯一真相是 verifier**：它跑 Python 脚本 + 哈希；模型说"完成"不算。
5. **客户端只做三件事**：条件读（`view`）、发命令（`courseRequest`）、渲染 slot。
6. **改任何"通过/不通过"的逻辑，都要同时改三个地方**：verifier、runtime-policy/persona、以及 `course-workflow*.spec.ts`。
