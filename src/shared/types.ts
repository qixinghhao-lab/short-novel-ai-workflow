// Shared types between main, preload, and renderer.
// Renderer NEVER receives plaintext API keys — only `hasKey` boolean.

export type ProviderKind = 'openai-compatible' | 'deepseek'

export interface ProviderConfig {
  id: number
  name: string
  kind: ProviderKind
  baseUrl: string
  model: string
  hasKey: boolean
  createdAt: string
  updatedAt: string
}

export interface ProviderConfigInput {
  name: string
  kind: ProviderKind
  baseUrl: string
  model: string
  apiKey?: string
}

export interface TestConnectionResult {
  ok: boolean
  durationMs: number
  httpStatus?: number
  modelEcho?: string
  responsePreview?: string
  error?: string
  via: 'models' | 'chat'
}

export interface FetchModelsResult {
  ok: boolean
  ids: string[]
  httpStatus?: number
  error?: string
}

// =========================================================================
// M2: Projects & workflow nodes
// =========================================================================

export type NodeKind = 'ai' | 'ai_structured' | 'manual'

export interface NodeDef {
  id: string
  step: number
  label: string
  kind: NodeKind
  /** Upstream node ids whose confirmed output feeds this node's context. */
  deps: string[]
  /** Default editable prompt template (Mustache-style {{var}}). */
  defaultPrompt: string
  /** Short hint shown in the right config pane. */
  hint?: string
}

export interface Project {
  id: number
  name: string
  userIdea: string
  targetWordCount: number
  globalRules: string
  currentNodeId: string | null
  defaultProviderId: number | null
  createdAt: string
  updatedAt: string
}

export interface ProjectInput {
  name: string
  userIdea?: string
  targetWordCount?: number
  globalRules?: string
  defaultProviderId?: number | null
}

export type ArtifactKind =
  | 'ai_output'
  | 'manual_edit'
  | 'ai_revision'
  | 'user_input'
  | 'confirmed'

export interface Artifact {
  id: number
  projectId: number
  nodeId: string
  runId: number | null
  kind: ArtifactKind
  content: string
  notes: string | null
  createdAt: string
}

export type RunStatus = 'pending' | 'running' | 'success' | 'error'

export interface NodeRun {
  id: number
  projectId: number
  nodeId: string
  promptVersionId: number | null
  providerId: number | null
  status: RunStatus
  error: string | null
  durationMs: number | null
  promptTokens: number | null
  completionTokens: number | null
  startedAt: string | null
  finishedAt: string | null
  createdAt: string
}

export interface PromptVersion {
  id: number
  projectId: number
  nodeId: string
  template: string
  isCurrent: boolean
  createdAt: string
}

export interface NodeConfig {
  projectId: number
  nodeId: string
  providerId: number | null
  temperature: number | null
  maxTokens: number | null
  topP: number | null
}

/** Aggregated node state for the left-pane status display. */
export type NodeStatus = 'empty' | 'draft' | 'running' | 'error' | 'confirmed'

export interface NodeStateView {
  nodeId: string
  status: NodeStatus
  latestRunId: number | null
  latestArtifactId: number | null
  lastError: string | null
}

export interface RunNodeInput {
  projectId: number
  nodeId: string
  /** Optional revision instruction; if present, treated as a rewrite request. */
  revisionInstruction?: string
}

// ---- Chapter loop ---------------------------------------------------------

export interface ChapterPlan {
  id: number
  projectId: number
  chapterIndex: number
  title: string
  wordTarget: number
  purpose: string
  povCharacter: string
  openingHook: string
  endingBeat: string
  involvedCharacters: string[]
  foreshadow: string[]
  callbacks: string[]
  bannedInChapter: string[]
}

export type ChapterDraftKind = 'initial' | 'rewrite'

export interface ChapterDraft {
  id: number
  projectId: number
  chapterIndex: number
  attempt: number
  kind: ChapterDraftKind
  content: string
  revisionInstruction: string | null
  durationMs: number | null
  createdAt: string
}

export interface ChapterReview {
  id: number
  projectId: number
  chapterIndex: number
  attempt: number
  draftId: number
  scoresJson: string
  severeIssues: string[]
  memoryUpdate: string | null
  passed: boolean
  manualOverride: boolean
  rawResponse: string | null
  createdAt: string
}

export interface ChapterStatus {
  chapter: ChapterPlan
  attempts: number
  passed: boolean
  passedManually: boolean
  latestDraftId: number | null
  latestReviewId: number | null
}

export interface ChapterLoopOptions {
  /** Default 3. The cap on write-review-rewrite cycles within a single chapter. */
  maxAttempts?: number
  /** Optional explicit chapter to (re)run. If omitted, picks the next unpassed chapter. */
  chapterIndex?: number
}

export type ChapterLoopReason = 'passed' | 'max_attempts' | 'no_chapters' | 'all_done'

export interface ChapterLoopResult {
  chapterIndex: number | null
  attemptsUsed: number
  passed: boolean
  reason: ChapterLoopReason
  latestDraftId: number | null
  latestReviewId: number | null
  message: string
}

// ---- Streaming events ----------------------------------------------------

export interface NodeStreamEvent {
  projectId: number
  nodeId: string
  runId: number
  phase: 'start' | 'chunk' | 'done' | 'error'
  chunk?: string
  error?: string
  artifactId?: number
}

export interface ChapterProgressEvent {
  projectId: number
  chapterIndex: number
  attempt: number
  phase:
    | 'write_start'
    | 'write_chunk'
    | 'write_done'
    | 'review_start'
    | 'review_chunk'
    | 'review_done'
    | 'passed'
    | 'failed'
    | 'rewrite_planned'
    | 'aborted'
  chunk?: string
  message?: string
  passed?: boolean
}

export type ManuscriptFormat = 'txt' | 'md'

export interface IpcApi {
  providers: {
    list(): Promise<ProviderConfig[]>
    create(input: ProviderConfigInput): Promise<ProviderConfig>
    update(id: number, input: Partial<ProviderConfigInput>): Promise<ProviderConfig>
    remove(id: number): Promise<void>
    test(id: number): Promise<TestConnectionResult>
    fetchModels(args: { baseUrl: string; apiKey: string }): Promise<FetchModelsResult>
    fetchModelsForExisting(id: number): Promise<FetchModelsResult>
  }
  projects: {
    list(): Promise<Project[]>
    create(input: ProjectInput): Promise<Project>
    update(id: number, input: Partial<ProjectInput>): Promise<Project>
    remove(id: number): Promise<void>
    get(id: number): Promise<Project>
    getMemory(id: number): Promise<string>
    setMemory(id: number, content: string): Promise<void>
  }
  nodes: {
    listDefs(): Promise<NodeDef[]>
    listStates(projectId: number): Promise<NodeStateView[]>
    getCurrentPrompt(projectId: number, nodeId: string): Promise<string>
    setPrompt(projectId: number, nodeId: string, template: string): Promise<void>
    listArtifacts(projectId: number, nodeId: string): Promise<Artifact[]>
    listRuns(projectId: number, nodeId: string): Promise<NodeRun[]>
    getConfig(projectId: number, nodeId: string): Promise<NodeConfig>
    setConfig(projectId: number, nodeId: string, patch: Partial<NodeConfig>): Promise<NodeConfig>
    run(input: RunNodeInput): Promise<{ runId: number; artifactId: number }>
    saveManualEdit(projectId: number, nodeId: string, content: string): Promise<Artifact>
    saveUserInput(projectId: number, nodeId: string, content: string): Promise<Artifact>
    /** If artifactId omitted, confirms the latest artifact. Otherwise confirms the chosen one. */
    confirm(projectId: number, nodeId: string, artifactId?: number): Promise<Artifact>
    /** Undo the latest confirmation. Returns true if something was unconfirmed. */
    unconfirm(projectId: number, nodeId: string): Promise<boolean>
    /** Cancel the in-flight run for (projectId, nodeId). Returns true if a run was actually aborted. */
    cancelRun(projectId: number, nodeId: string): Promise<boolean>
  }
  chapters: {
    parseFromOutline(projectId: number): Promise<ChapterPlan[]>
    /** Patch a single chapter plan in place. Provide only fields you want changed. */
    updatePlan(
      planId: number,
      patch: Partial<{
        title: string
        wordTarget: number
        purpose: string
        povCharacter: string
        openingHook: string
        endingBeat: string
        involvedCharacters: string[]
        foreshadow: string[]
        callbacks: string[]
        bannedInChapter: string[]
      }>
    ): Promise<ChapterPlan>
    list(projectId: number): Promise<ChapterStatus[]>
    listDrafts(projectId: number, chapterIndex: number): Promise<ChapterDraft[]>
    listReviews(projectId: number, chapterIndex: number): Promise<ChapterReview[]>
    runOne(projectId: number, options?: ChapterLoopOptions): Promise<ChapterLoopResult>
    runAll(projectId: number, options?: ChapterLoopOptions): Promise<ChapterLoopResult[]>
    cancelRun(projectId: number): Promise<boolean>
    manualOverride(reviewId: number): Promise<void>
    getManuscript(projectId: number): Promise<string>
    exportManuscript(
      projectId: number,
      format: ManuscriptFormat,
      filename?: string
    ): Promise<{ path: string | null }>
  }
  events: {
    /** Subscribe to AI-stream events for any node run. Returns an unsubscribe fn. */
    onNodeStream(cb: (e: NodeStreamEvent) => void): () => void
    /** Subscribe to chapter-loop progress events. Returns an unsubscribe fn. */
    onChapterProgress(cb: (e: ChapterProgressEvent) => void): () => void
  }
}
