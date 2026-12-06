import { useEffect, useMemo, useState } from 'react'
import { FileText, Link2, Unlink, X } from 'lucide-react'
import type { Connection, Project } from '@shared/types'
import { useModalEscape } from '../lib/modalEscape'
import { linkableProjectsFor, linkedProjectsFor } from '../lib/projectLinks'

interface Props {
  project: Project
  projects: Project[]
  connections: Connection[]
  onLink(linkedProjectId: string): Promise<void>
  onUnlink(linkedProjectId: string): Promise<void>
  onOpen(linkedProjectId: string): void
  onClose(): void
}

export function LinkedProjectsDialog({
  project,
  projects,
  connections,
  onLink,
  onUnlink,
  onOpen,
  onClose
}: Props) {
  const projectsById = useMemo(
    () => new Map(projects.map((candidate) => [candidate.id, candidate])),
    [projects]
  )
  const linked = useMemo(
    () => linkedProjectsFor(project, projectsById),
    [project, projectsById]
  )
  const candidates = useMemo(
    () => linkableProjectsFor(project, projects),
    [project, projects]
  )
  const [targetProjectId, setTargetProjectId] = useState(candidates[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useModalEscape(onClose, true, busy)

  // Keep the picker on a project that can still be linked after each change.
  useEffect(() => {
    if (candidates.some((candidate) => candidate.id === targetProjectId)) return
    setTargetProjectId(candidates[0]?.id ?? '')
  }, [candidates, targetProjectId])

  function locationFor(target: Project): string {
    const connection = connections.find((item) => item.id === target.connectionId)
    return connection?.kind === 'ssh'
      ? `${connection.sshAlias ?? connection.name}:${target.folder}`
      : target.folder
  }

  async function run(operation: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={() => !busy && onClose()}
    >
      <section
        className="modal linked-projects-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="linked-projects-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-heading">
          <div>
            <span className="eyebrow">SIDEBAR SHORTCUTS</span>
            <h2 id="linked-projects-title">Linked LaTeX projects</h2>
          </div>
          <button
            className="icon-button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close linked projects dialog"
          >
            <X size={17} />
          </button>
        </div>

        <div className="transfer-session-source">
          <Link2 size={17} />
          <span>
            <strong>{project.name}</strong>
            <small>Shortcuts appear under this project in the sidebar</small>
          </span>
        </div>

        {linked.length > 0 && (
          <ul className="linked-projects-list" aria-label="Linked LaTeX projects">
            {linked.map((target) => (
              <li key={target.id}>
                <FileText size={14} aria-hidden="true" />
                <span className="linked-projects-identity">
                  <strong>{target.name}</strong>
                  <small title={locationFor(target)}>{locationFor(target)}</small>
                </span>
                <button
                  className="secondary-button"
                  disabled={busy}
                  onClick={() => {
                    onOpen(target.id)
                    onClose()
                  }}
                >
                  Open
                </button>
                <button
                  className="secondary-button"
                  disabled={busy}
                  aria-label={`Remove link to ${target.name}`}
                  onClick={() => void run(() => onUnlink(target.id))}
                >
                  <Unlink size={13} /> Remove
                </button>
              </li>
            ))}
          </ul>
        )}

        {candidates.length > 0 ? (
          <label className="field">
            <span>{linked.length > 0 ? 'LINK ANOTHER LATEX PROJECT' : 'LATEX PROJECT'}</span>
            <select
              value={targetProjectId}
              onChange={(event) => setTargetProjectId(event.target.value)}
              disabled={busy}
            >
              {candidates.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name} — {locationFor(candidate)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="transfer-session-note linked-projects-empty">
            {linked.length > 0
              ? 'Every LaTeX project is already linked here.'
              : 'There is no LaTeX project to link yet. Create one with New project, then link it here.'}
          </p>
        )}
        <p className="transfer-session-note">
          A link is only a shortcut. The LaTeX project keeps its own folder,
          chats, and settings, and stays in its usual place in the sidebar.
          Removing a link deletes nothing.
        </p>
        {error && <p className="form-error">{error}</p>}
        <div className="modal-actions">
          <button className="secondary-button" onClick={onClose} disabled={busy}>
            Done
          </button>
          {candidates.length > 0 && (
            <button
              className="primary-button"
              onClick={() => void run(() => onLink(targetProjectId))}
              disabled={busy || !targetProjectId}
            >
              <Link2 size={14} /> {busy ? 'Linking…' : 'Link project'}
            </button>
          )}
        </div>
      </section>
    </div>
  )
}
