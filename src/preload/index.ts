import { contextBridge, ipcRenderer } from 'electron'
import type { IpcApi, NodeStreamEvent, ChapterProgressEvent } from '@shared/types'

const CH_NODE_STREAM = 'events:nodeStream'
const CH_CHAPTER_PROGRESS = 'events:chapterProgress'

const api: IpcApi = {
  providers: {
    list: () => ipcRenderer.invoke('providers:list'),
    create: (input) => ipcRenderer.invoke('providers:create', input),
    update: (id, input) => ipcRenderer.invoke('providers:update', id, input),
    remove: (id) => ipcRenderer.invoke('providers:remove', id),
    test: (id) => ipcRenderer.invoke('providers:test', id),
    fetchModels: (args) => ipcRenderer.invoke('providers:fetchModels', args),
    fetchModelsForExisting: (id) => ipcRenderer.invoke('providers:fetchModelsForExisting', id)
  },
  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    create: (input) => ipcRenderer.invoke('projects:create', input),
    update: (id, input) => ipcRenderer.invoke('projects:update', id, input),
    remove: (id) => ipcRenderer.invoke('projects:remove', id),
    get: (id) => ipcRenderer.invoke('projects:get', id),
    getMemory: (id) => ipcRenderer.invoke('projects:getMemory', id),
    setMemory: (id, content) => ipcRenderer.invoke('projects:setMemory', id, content)
  },
  nodes: {
    listDefs: () => ipcRenderer.invoke('nodes:listDefs'),
    listStates: (projectId) => ipcRenderer.invoke('nodes:listStates', projectId),
    getCurrentPrompt: (projectId, nodeId) =>
      ipcRenderer.invoke('nodes:getCurrentPrompt', projectId, nodeId),
    setPrompt: (projectId, nodeId, template) =>
      ipcRenderer.invoke('nodes:setPrompt', projectId, nodeId, template),
    listArtifacts: (projectId, nodeId) =>
      ipcRenderer.invoke('nodes:listArtifacts', projectId, nodeId),
    listRuns: (projectId, nodeId) => ipcRenderer.invoke('nodes:listRuns', projectId, nodeId),
    getConfig: (projectId, nodeId) => ipcRenderer.invoke('nodes:getConfig', projectId, nodeId),
    setConfig: (projectId, nodeId, patch) =>
      ipcRenderer.invoke('nodes:setConfig', projectId, nodeId, patch),
    run: (input) => ipcRenderer.invoke('nodes:run', input),
    saveManualEdit: (projectId, nodeId, content) =>
      ipcRenderer.invoke('nodes:saveManualEdit', projectId, nodeId, content),
    saveUserInput: (projectId, nodeId, content) =>
      ipcRenderer.invoke('nodes:saveUserInput', projectId, nodeId, content),
    confirm: (projectId, nodeId, artifactId) =>
      ipcRenderer.invoke('nodes:confirm', projectId, nodeId, artifactId),
    unconfirm: (projectId, nodeId) =>
      ipcRenderer.invoke('nodes:unconfirm', projectId, nodeId),
    cancelRun: (projectId, nodeId) => ipcRenderer.invoke('nodes:cancelRun', projectId, nodeId)
  },
  chapters: {
    parseFromOutline: (projectId) => ipcRenderer.invoke('chapters:parseFromOutline', projectId),
    updatePlan: (planId, patch) => ipcRenderer.invoke('chapters:updatePlan', planId, patch),
    list: (projectId) => ipcRenderer.invoke('chapters:list', projectId),
    listDrafts: (projectId, chapterIndex) =>
      ipcRenderer.invoke('chapters:listDrafts', projectId, chapterIndex),
    listReviews: (projectId, chapterIndex) =>
      ipcRenderer.invoke('chapters:listReviews', projectId, chapterIndex),
    runOne: (projectId, options) =>
      ipcRenderer.invoke('chapters:runOne', projectId, options ?? {}),
    runAll: (projectId, options) =>
      ipcRenderer.invoke('chapters:runAll', projectId, options ?? {}),
    cancelRun: (projectId) => ipcRenderer.invoke('chapters:cancelRun', projectId),
    manualOverride: (reviewId) => ipcRenderer.invoke('chapters:manualOverride', reviewId),
    getManuscript: (projectId) => ipcRenderer.invoke('chapters:getManuscript', projectId),
    exportManuscript: (projectId, format, filename) =>
      ipcRenderer.invoke('chapters:exportManuscript', projectId, format, filename)
  },
  events: {
    onNodeStream(cb: (e: NodeStreamEvent) => void) {
      const handler = (_: unknown, payload: NodeStreamEvent): void => cb(payload)
      ipcRenderer.on(CH_NODE_STREAM, handler)
      return () => ipcRenderer.removeListener(CH_NODE_STREAM, handler)
    },
    onChapterProgress(cb: (e: ChapterProgressEvent) => void) {
      const handler = (_: unknown, payload: ChapterProgressEvent): void => cb(payload)
      ipcRenderer.on(CH_CHAPTER_PROGRESS, handler)
      return () => ipcRenderer.removeListener(CH_CHAPTER_PROGRESS, handler)
    }
  }
}

contextBridge.exposeInMainWorld('api', api)
