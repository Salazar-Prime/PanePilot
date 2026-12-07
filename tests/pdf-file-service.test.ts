import { chmodSync, mkdirSync, mkdtempSync, openSync, closeSync, ftruncateSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { readProjectPdf, validatePdfPath } from '../src/main/pdf-file-service'
import { openLocalPathAsync, previewLocalFile, previewLocalFileAsync } from '../src/main/file-service'
import { openRemotePath, previewRemoteFileAsync } from '../src/main/remote-file-service'
import { PDF_PREVIEW_LIMIT } from '../src/shared/pdf'
import type { Connection } from '../src/shared/types'

const local = { id: 'local', kind: 'local', name: 'Local', sshAlias: null } as Connection
const remote = { id: 'ssh:pdf-fixture', kind: 'ssh', name: 'Fixture', sshAlias: 'pdf-fixture' } as Connection
const roots: string[] = []
const originalPath = process.env.PATH

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'panepilot-pdf-files-'))
  roots.push(root)
  const project = join(root, 'project')
  const bin = join(root, 'bin')
  mkdirSync(project); mkdirSync(bin)
  // Run the exact production Python readers against fixtures, never a real SSH host.
  const ssh = join(bin, 'ssh')
  writeFileSync(ssh, '#!/bin/sh\nfor arg in "$@"; do command="$arg"; done\nexec /bin/sh -c "$command"\n')
  chmodSync(ssh, 0o700)
  process.env.PATH = `${bin}:${originalPath ?? ''}`
  return { root, project }
}

afterEach(() => {
  if (originalPath === undefined) delete process.env.PATH
  else process.env.PATH = originalPath
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe.each([local, remote])('project PDF reads on $kind', (connection) => {
  it('reads complete PDFs over 1 MB asynchronously without putting bytes into ordinary previews', async () => {
    const { project } = fixture()
    const bytes = Buffer.alloc(2 * 1024 * 1024, 32)
    bytes.write('%PDF-1.4\n')
    writeFileSync(join(project, 'paper.PDF'), bytes)
    const document = await readProjectPdf(project, connection, 'paper.PDF')
    expect(Buffer.from(document.dataBase64, 'base64').equals(bytes)).toBe(true)
    expect(document.size).toBe(bytes.length)
    expect(Number.isFinite(Date.parse(document.modifiedAt))).toBe(true)
    const preview = connection.kind === 'local'
      ? previewLocalFile(project, 'paper.PDF') : await previewRemoteFileAsync('pdf-fixture', project, 'paper.PDF')
    expect(preview).toMatchObject({ content: '', binary: true, truncated: false, imageDataUrl: null })
    const opened = connection.kind === 'local'
      ? await openLocalPathAsync(project, 'paper.PDF') : await openRemotePath('pdf-fixture', project, 'paper.PDF')
    expect(opened.preview).toEqual(preview)
    if (connection.kind === 'local') expect(await previewLocalFileAsync(project, 'paper.PDF')).toEqual(preview)
  })

  it('rejects traversal, escaping symlinks, directories and malformed content', async () => {
    const { root, project } = fixture()
    writeFileSync(join(root, 'secret.pdf'), '%PDF-1.4\n')
    symlinkSync(join(root, 'secret.pdf'), join(project, 'escape.pdf'))
    mkdirSync(join(project, 'folder.pdf'))
    writeFileSync(join(project, 'fake.pdf'), 'plain text without zero bytes')
    await expect(readProjectPdf(project, connection, '../secret.pdf')).rejects.toThrow('inside the project')
    await expect(readProjectPdf(project, connection, 'escape.pdf')).rejects.toThrow('outside the project')
    await expect(readProjectPdf(project, connection, 'folder.pdf')).rejects.toThrow('regular file')
    await expect(readProjectPdf(project, connection, 'fake.pdf')).rejects.toThrow('not a valid PDF')
    await expect(readProjectPdf(project, connection, 'missing.pdf')).rejects.toThrow()
    const preview = connection.kind === 'local'
      ? previewLocalFile(project, 'fake.pdf') : await previewRemoteFileAsync('pdf-fixture', project, 'fake.pdf')
    expect(preview.binary).toBe(true)
    expect(preview.content).toBe('')
  })

  it('rejects oversized files before transferring their content', async () => {
    const { project } = fixture()
    const file = openSync(join(project, 'huge.pdf'), 'w')
    ftruncateSync(file, PDF_PREVIEW_LIMIT + 1); closeSync(file)
    await expect(readProjectPdf(project, connection, 'huge.pdf')).rejects.toThrow('32 MB')
  })
})

it('validates PDF request paths before cache or host access', () => {
  for (const path of [null, 42, '', '/tmp/paper.pdf', '../paper.pdf', 'folder/../paper.pdf', 'bad\0.pdf', 'file.txt']) {
    expect(() => validatePdfPath(path as string)).toThrow('inside the project')
  }
  expect(() => validatePdfPath('my folder/paper.PDF')).not.toThrow()
})
