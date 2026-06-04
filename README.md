# 知乎短篇 AI 小说写作工作流

> Zhihu-style AI Novel Workflow

![Electron](https://img.shields.io/badge/Electron-32-47848f?logo=electron&logoColor=fff)
![React](https://img.shields.io/badge/React-18-61dafb?logo=react&logoColor=111)
![TypeScript](https://img.shields.io/badge/TypeScript-5.5-3178c6?logo=typescript&logoColor=fff)
![SQLite](https://img.shields.io/badge/SQLite-local-003b57?logo=sqlite&logoColor=fff)
![License](https://img.shields.io/badge/license-MIT-f45b14)

这是一个面向中文短篇小说创作的本地桌面工作流工具。

它不是知乎官方项目，也不是单纯的聊天框。它更像一个把短篇小说拆成稳定流程的写作控制台：先把模糊灵感整理成可写的故事核，再逐步生成人物、资料、结构、大纲、章节卡，最后进入“写作 - 审查 - 重写”的章节循环。

很多 AI 写作工具的问题不在于不会生成文字，而在于上下文太散。作者临时复制一堆设定给模型，模型写完一段又忘掉前面的约束；大纲看起来很完整，真正落到正文时却开始跑偏；章节写出来了，但对话比例、受限视角、伏笔回收、章末落点和平台节奏又没人盯。

这个项目就是为了解决这些麻烦做的。

它把“短篇从灵感到交付稿”的过程拆成一串节点，每个节点都能保存输出、确认版本、继续改写。等进入正文章节时，模型拿到的不再是一条孤立命令，而是一整套已经确认过的上下文：项目灵感、人物设定、资料补完、相似结构、大纲、章节卡、前文复盘和写作规范。

## 工作流总览

```mermaid
flowchart LR
  A["模糊灵感"] --> B["具象参考段"]
  B --> C["三段式扩写"]
  C --> D["简要人物设定"]
  D --> E["支撑问题清单"]
  E --> F["用户补充资料"]
  F --> G["资料补完"]
  G --> H["详细人物设定"]
  H --> I["相似题材结构提炼"]
  I --> J["全方位统筹大纲"]
  J --> K["章节卡解析"]
  K --> L["正文写作"]
  L --> M["严格审查"]
  M --> N{"是否通过"}
  N -- "通过" --> O["进入下一章"]
  N -- "不通过" --> P["定向重写"]
  P --> M
```

## 为什么不是直接让 AI 写

短篇小说看起来字数不长，真正难的是“前后合不合”。

一个好点子如果直接丢给 AI，很容易变成一篇顺滑但空的文章。开头有情绪，中段开始糊，结尾靠几句总结硬收。人物说话像在解释设定，伏笔像任务清单，正文越看越像模型在完成作文。

所以这个项目把写作过程拆开：

| 阶段 | 解决的问题 |
|---|---|
| 灵感具象化 | 把一句模糊想法变成可扩展的故事参考段。 |
| 结构扩写 | 让故事先有起承转合，而不是马上写正文。 |
| 人物设定 | 先确定人物声音、关系和冲突，不让角色变成工具人。 |
| 资料补完 | 把支撑正文的问题问清楚，减少写到一半才补设定。 |
| 大纲统筹 | 把短篇拆成章节卡，明确每章目的、钩子、落点和禁用项。 |
| 章节循环 | 每章自动写作、审查、失败后按问题重写。 |

## 核心功能

### 1. Provider 管理

工具支持 `openai-compatible` 和 `deepseek` 两类 Provider。

你可以在设置里填写 base URL、模型名和 API Key，并测试连接、拉取模型列表。API Key 在主进程侧保存，渲染进程只知道有没有 key，不直接拿明文。

### 2. 项目管理

每个项目会记录：

- 项目名称
- 初始灵感
- 目标字数
- 全局规则
- 默认 Provider
- 项目记忆
- 当前节点状态

数据保存在本地 SQLite 里，适合自己电脑上持续打磨，不依赖远端账号系统。

### 3. 节点式写作流程

每个 AI 节点都有自己的 prompt 模板、依赖节点和确认输出。

你可以逐个节点运行，也可以一键跑完整流程。节点输出不会直接覆盖一切，而是作为 artifact 保存下来。满意后再确认，后续节点才会拿它当正式上下文。

这比在聊天窗口里连续追问更稳。因为每一步都知道自己依赖什么，也知道前一步哪个版本已经被作者确认。

### 4. 正文章节循环

大纲确认后，工具会解析章节卡。

章节循环会按“写作 - 审查 - 必要时重写”的方式推进：

- 按章节卡生成正文。
- 用审查 prompt 检查受限视角、对话占比、情节推进、情绪落点、场景感官、伏笔回收和去 AI 味。
- 审查不通过时，带着问题进入定向重写。
- 每章可以设置最大尝试次数。
- 支持单章运行，也支持跑完所有未通过章节。

### 5. 章节稿件和导出

章节通过后可以合并为完整稿件预览。

工具目前支持导出：

- Markdown
- TXT

也可以直接复制全文，方便继续在别处整理、投稿或二次编辑。

### 6. 本地优先

这是一个本地桌面应用。

项目数据库、运行记录、章节稿件和 Provider 配置都保存在本机。真实 AI 调用只在你配置 Provider 并主动运行节点时发生。

## 已实现能力

- Electron 桌面端壳层。
- React + TypeScript 渲染界面。
- 本地 SQLite 数据库和迁移。
- Provider 新建、编辑、删除、测试连接和模型拉取。
- API Key 主进程侧加密保存。
- 项目新建、编辑、删除、搜索和排序。
- 节点定义、节点状态、prompt 版本、运行记录和 artifact 确认。
- 一键全流程自动运行。
- 章节卡解析。
- 章节写作、审查、重写循环。
- 流式输出进度展示。
- 章节稿件预览、复制、Markdown/TXT 导出。
- 基础测试覆盖：解析、重试、行级 diff。

## 适合谁

- 想把知乎风格短篇小说流程拆成固定工作台的人。
- 不想每次写作都重新复制一堆上下文给 AI 的人。
- 想让模型按章节卡、人物设定、伏笔和审查规则写正文的人。
- 想保留每一步 AI 输出和确认版本的人。
- 想在本机管理灵感、结构、大纲、章节稿和 Provider 配置的人。

## 技术栈

- Electron
- electron-vite
- React
- TypeScript
- SQLite / better-sqlite3
- Zod
- Vitest

## 本地运行

```bash
npm install
npm run dev
```

## 常用命令

```bash
npm run typecheck
npm run test
npm run build
npm run dist:win
```

`dist:win` 会生成 Windows 便携 ZIP，输出到 `release/`。该目录不会提交到仓库。

## 项目结构

```text
src/
  main/                    Electron 主进程、SQLite、IPC、AI client
  preload/                 preload bridge
  renderer/                React 渲染端
  shared/                  主进程和渲染端共享类型、节点定义、prompt 模板
test/                      Vitest 测试
electron-builder.yml       打包配置
electron.vite.config.ts    electron-vite 配置
```

## 安全说明

- API Key 不写入源码。
- 渲染进程不接收明文 API Key。
- 本地会使用 Electron `safeStorage` 加密保存 key；如果系统不可用，会降级为明文并在日志中提示。
- `.env`、本地数据库、构建产物和打包产物已经加入 `.gitignore`。

## 项目状态

这个项目仍在更新中。

当前框架已经可运行，核心写作流程、Provider、节点状态、章节循环和导出能力已经搭好。后续还可以继续补更细的工作流配置、导入导出、截图文档、更多 Provider 适配、项目备份和更稳的审查规则。

欢迎大家灵光一现，直接开 issue 或 PR，把这个工具继续往更顺手、更适合中文短篇写作的方向完善。

## 参与贡献

先看 [ROADMAP.md](ROADMAP.md) 了解方向，再看 [CONTRIBUTING.md](CONTRIBUTING.md) 了解贡献方式。

小修小补可以直接提 PR。较大的功能建议先开 issue，把要解决的写作问题说清楚。

## 开源协议

本项目使用 MIT License，详见 [LICENSE](LICENSE)。
