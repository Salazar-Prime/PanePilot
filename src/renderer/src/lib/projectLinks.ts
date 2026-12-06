import type { Project } from '@shared/types'

/** Only a terminal project keeps shortcuts, and only to LaTeX projects. */
export function canLinkProjects(project: Pick<Project, 'type' | 'archived'>): boolean {
  return project.type === 'terminal' && !project.archived
}

function isLinkTarget(project: Project | undefined, sourceId: string): project is Project {
  return Boolean(
    project && project.type === 'latex' && !project.archived && project.id !== sourceId
  )
}

/**
 * The LaTeX projects a project links to, oldest link first. An archived or
 * removed target is skipped rather than shown as a dead shortcut; restoring it
 * brings the shortcut back because the saved link is untouched.
 */
export function linkedProjectsFor(
  project: Pick<Project, 'id' | 'type' | 'archived' | 'linkedProjectIds'>,
  projectsById: ReadonlyMap<string, Project>
): Project[] {
  if (!canLinkProjects(project)) return []
  const seen = new Set<string>()
  return (project.linkedProjectIds ?? []).flatMap((id) => {
    if (seen.has(id)) return []
    seen.add(id)
    const target = projectsById.get(id)
    return isLinkTarget(target, project.id) ? [target] : []
  })
}

/** LaTeX projects that can still be linked, by name. */
export function linkableProjectsFor(
  project: Pick<Project, 'id' | 'type' | 'archived' | 'linkedProjectIds'>,
  projects: readonly Project[]
): Project[] {
  if (!canLinkProjects(project)) return []
  const linked = new Set(project.linkedProjectIds ?? [])
  return projects
    .filter((candidate) => isLinkTarget(candidate, project.id) && !linked.has(candidate.id))
    .sort(
      (left, right) =>
        left.name.localeCompare(right.name) || left.id.localeCompare(right.id)
    )
}
