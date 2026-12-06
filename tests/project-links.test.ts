import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Store } from '../src/main/store'
import {
  canLinkProjects,
  linkableProjectsFor,
  linkedProjectsFor
} from '../src/renderer/src/lib/projectLinks'
import type { Project } from '../src/shared/types'

let appDataPath = ''
let store: Store | null = null

beforeEach(() => {
  appDataPath = mkdtempSync(join(tmpdir(), 'panepilot-project-links-'))
})

afterEach(() => {
  store?.close()
  store = null
  rmSync(appDataPath, { recursive: true, force: true })
})

function openStore(): Store {
  store = new Store(appDataPath)
  store.syncConnections([])
  return store
}

function folder(name: string): string {
  const path = join(appDataPath, name)
  mkdirSync(path, { recursive: true })
  return path
}

function terminalProject(target: Store, name: string): Project {
  return target.createProject({
    type: 'terminal',
    name,
    connectionId: 'local',
    folder: folder(name),
    repositoryUrl: null
  })
}

function latexProject(target: Store, name: string): Project {
  return target.createProject({
    type: 'latex',
    name,
    connectionId: 'local',
    folder: folder(name),
    repositoryUrl: null,
    latex: {
      mainFile: 'main.tex',
      overleafUrl: null,
      contextFolder: 'context',
      compiler: 'auto'
    }
  })
}

describe('project links in the store', () => {
  it('links LaTeX projects in order without changing either project', () => {
    const target = openStore()
    const code = terminalProject(target, 'code')
    const paper = latexProject(target, 'paper')
    const thesis = latexProject(target, 'thesis')
    expect(code.linkedProjectIds).toEqual([])

    target.linkProject(code.id, paper.id)
    target.linkProject(code.id, thesis.id)
    // Repeating a link is a no-op and must not reorder or duplicate it.
    target.linkProject(code.id, paper.id)

    const linked = target.getProjectForRenderer(code.id)!
    expect(linked.linkedProjectIds).toEqual([paper.id, thesis.id])
    expect(linked.folder).toBe(code.folder)
    expect(
      linked.activities.filter((activity) => activity.kind === 'project-linked')
    ).toHaveLength(2)

    const untouched = target.getProjectForRenderer(paper.id)!
    expect(untouched.linkedProjectIds).toEqual([])
    expect(untouched.folder).toBe(paper.folder)
    expect(untouched.type).toBe('latex')
    expect(untouched.archived).toBe(false)
    expect(
      target.listProjectsForRenderer().find((item) => item.id === code.id)!
        .linkedProjectIds
    ).toEqual([paper.id, thesis.id])
  })

  it('rejects links that are not terminal-to-LaTeX', () => {
    const target = openStore()
    const code = terminalProject(target, 'code')
    const other = terminalProject(target, 'other')
    const paper = latexProject(target, 'paper')
    const archived = latexProject(target, 'archived')
    target.archiveProject(archived.id, true)

    expect(() => target.linkProject('missing', paper.id)).toThrow('Project not found.')
    expect(() => target.linkProject(code.id, 'missing')).toThrow(
      'The LaTeX project was not found.'
    )
    expect(() => target.linkProject(code.id, other.id)).toThrow(
      'Only a LaTeX project can be linked.'
    )
    expect(() => target.linkProject(code.id, code.id)).toThrow(
      'Only a LaTeX project can be linked.'
    )
    expect(() => target.linkProject(paper.id, paper.id)).toThrow(
      'Only a terminal project can link a LaTeX project.'
    )
    expect(() => target.linkProject(code.id, archived.id)).toThrow(
      'Restore the LaTeX project before linking it.'
    )
    expect(target.getProjectForRenderer(code.id)!.linkedProjectIds).toEqual([])
  })

  it('removes only the shortcut when unlinking', () => {
    const target = openStore()
    const code = terminalProject(target, 'code')
    const paper = latexProject(target, 'paper')
    target.linkProject(code.id, paper.id)

    target.unlinkProject(code.id, paper.id)
    // A second removal has nothing to delete and records no activity.
    target.unlinkProject(code.id, paper.id)

    const unlinked = target.getProjectForRenderer(code.id)!
    expect(unlinked.linkedProjectIds).toEqual([])
    expect(
      unlinked.activities.filter((activity) => activity.kind === 'project-unlinked')
    ).toHaveLength(1)
    expect(target.getProjectForRenderer(paper.id)).not.toBeNull()
    expect(() => target.unlinkProject('missing', paper.id)).toThrow('Project not found.')
  })

  it('keeps a link while its LaTeX project is archived and drops it on removal', () => {
    const target = openStore()
    const code = terminalProject(target, 'code')
    const paper = latexProject(target, 'paper')
    target.linkProject(code.id, paper.id)

    target.archiveProject(paper.id, true)
    expect(target.getProjectForRenderer(code.id)!.linkedProjectIds).toEqual([paper.id])
    target.archiveProject(paper.id, false)
    expect(target.getProjectForRenderer(code.id)!.linkedProjectIds).toEqual([paper.id])

    target.archiveProject(paper.id, true)
    target.deleteProject(paper.id)
    expect(target.getProjectForRenderer(code.id)!.linkedProjectIds).toEqual([])
    expect(target.getProjectForRenderer(code.id)!.folder).toBe(code.folder)
  })

  it('drops its links when the linking project is removed', () => {
    const target = openStore()
    const code = terminalProject(target, 'code')
    const paper = latexProject(target, 'paper')
    target.linkProject(code.id, paper.id)

    target.archiveProject(code.id, true)
    target.deleteProject(code.id)

    expect(target.getProjectForRenderer(paper.id)).not.toBeNull()
    const database = new DatabaseSync(join(appDataPath, 'project-console.sqlite'))
    try {
      expect(database.prepare('SELECT COUNT(*) AS total FROM project_links').get())
        .toMatchObject({ total: 0 })
    } finally {
      database.close()
    }
  })

  it('adds the links table to a database from the previous schema', () => {
    const first = openStore()
    const code = terminalProject(first, 'code')
    const paper = latexProject(first, 'paper')
    first.close()
    store = null

    const legacy = new DatabaseSync(join(appDataPath, 'project-console.sqlite'))
    legacy.exec('DROP TABLE project_links; PRAGMA user_version = 26;')
    legacy.close()

    const migrated = openStore()
    expect(migrated.getProjectForRenderer(code.id)!.linkedProjectIds).toEqual([])
    migrated.linkProject(code.id, paper.id)
    expect(migrated.getProjectForRenderer(code.id)!.linkedProjectIds).toEqual([paper.id])
    migrated.close()
    store = null

    // The link survives a restart, and the schema version moved forward.
    const reopened = openStore()
    expect(reopened.getProjectForRenderer(code.id)!.linkedProjectIds).toEqual([paper.id])
    const database = new DatabaseSync(join(appDataPath, 'project-console.sqlite'))
    try {
      expect(database.prepare('PRAGMA user_version').get()).toMatchObject({
        user_version: 27
      })
      expect(database.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      database.close()
    }
  })
})

function project(
  id: string,
  type: Project['type'],
  overrides: Partial<Project> = {}
): Project {
  return {
    id,
    type,
    name: id,
    icon: null,
    connectionId: 'local',
    folder: `/tmp/${id}`,
    repositoryUrl: null,
    latex: null,
    linkedProjectIds: [],
    state: 'idle',
    archived: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    sessions: [],
    actions: [],
    activities: [],
    ...overrides
  }
}

function lookup(projects: Project[]): Map<string, Project> {
  return new Map(projects.map((item) => [item.id, item]))
}

describe('sidebar project shortcuts', () => {
  const paper = project('paper', 'latex')
  const thesis = project('thesis', 'latex', { name: 'A thesis' })
  const archivedPaper = project('archived', 'latex', { archived: true })
  const sibling = project('sibling', 'terminal')

  it('resolves links in saved order and skips unusable targets', () => {
    const code = project('code', 'terminal', {
      linkedProjectIds: ['thesis', 'archived', 'missing', 'sibling', 'paper', 'thesis', 'code']
    })
    const all = [code, paper, thesis, archivedPaper, sibling]

    expect(linkedProjectsFor(code, lookup(all)).map((item) => item.id)).toEqual([
      'thesis',
      'paper'
    ])
  })

  it('shows an archived target again once it is restored', () => {
    const code = project('code', 'terminal', { linkedProjectIds: ['archived'] })
    const restored = { ...archivedPaper, archived: false }

    expect(linkedProjectsFor(code, lookup([code, archivedPaper]))).toEqual([])
    expect(linkedProjectsFor(code, lookup([code, restored]))).toEqual([restored])
  })

  it('offers only unlinked active LaTeX projects, by name', () => {
    const code = project('code', 'terminal', { linkedProjectIds: ['paper'] })
    const all = [code, paper, thesis, archivedPaper, sibling]

    expect(linkableProjectsFor(code, all).map((item) => item.id)).toEqual(['thesis'])
    expect(
      linkableProjectsFor(project('empty', 'terminal'), all).map((item) => item.id)
    ).toEqual(['thesis', 'paper'])
  })

  it('never gives shortcuts to LaTeX or archived projects', () => {
    const latexSource = project('source', 'latex', { linkedProjectIds: ['paper'] })
    const archivedSource = project('old', 'terminal', {
      archived: true,
      linkedProjectIds: ['paper']
    })
    const all = [latexSource, archivedSource, paper]

    expect(canLinkProjects(latexSource)).toBe(false)
    expect(canLinkProjects(archivedSource)).toBe(false)
    expect(linkedProjectsFor(latexSource, lookup(all))).toEqual([])
    expect(linkedProjectsFor(archivedSource, lookup(all))).toEqual([])
    expect(linkableProjectsFor(latexSource, all)).toEqual([])
  })

  it('tolerates a project snapshot without link data', () => {
    const legacy = { ...project('code', 'terminal') } as Partial<Project> & Project
    delete (legacy as Partial<Project>).linkedProjectIds

    expect(linkedProjectsFor(legacy, lookup([legacy, paper]))).toEqual([])
    expect(linkableProjectsFor(legacy, [legacy, paper])).toEqual([paper])
  })
})
