import { useEffect, useState } from 'react'
import type { Project } from '@shared/types'
import { ProjectPicker } from '../components/ProjectPicker'
import { NodeWorkspaceView } from '../components/NodeWorkspaceView'

export function Workspace() {
  const [projects, setProjects] = useState<Project[]>([])
  const [activeId, setActiveId] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)

  async function refresh() {
    setProjects(await window.api.projects.list())
    setLoading(false)
  }

  useEffect(() => {
    refresh()
  }, [])

  const active = activeId != null ? projects.find((p) => p.id === activeId) ?? null : null

  if (loading) return <div className="placeholder">加载中…</div>

  if (!active) {
    return (
      <ProjectPicker
        projects={projects}
        onPick={(p) => setActiveId(p.id)}
        onChange={refresh}
      />
    )
  }

  return (
    <NodeWorkspaceView
      project={active}
      onProjectChange={async () => {
        await refresh()
      }}
      onBack={() => setActiveId(null)}
    />
  )
}
