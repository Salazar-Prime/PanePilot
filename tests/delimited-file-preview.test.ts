import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { openLocalPathAsync, previewLocalFileAsync, writeLocalFile } from '../src/main/file-service'
import { openRemotePath, previewRemoteFileAsync, writeRemoteFile } from '../src/main/remote-file-service'

const roots: string[] = []
const originalPath = process.env.PATH
const MIB = 1024 * 1024
const CSV_PREVIEW_LIMIT = 25 * MIB

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'panepilot-delimited-preview-'))
  roots.push(root)
  const project = join(root, 'project')
  const bin = join(root, 'bin')
  mkdirSync(project)
  mkdirSync(bin)
  // Run the production remote Python readers against this local fixture only.
  const ssh = join(bin, 'ssh')
  writeFileSync(ssh, '#!/bin/sh\nfor arg in "$@"; do command="$arg"; done\nexec /bin/sh -c "$command"\n')
  chmodSync(ssh, 0o700)
  process.env.PATH = `${bin}:${originalPath ?? ''}`
  return { project }
}

afterEach(() => {
  if (originalPath === undefined) delete process.env.PATH
  else process.env.PATH = originalPath
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const targets = [
  {
    name: 'local',
    preview: (root: string, path: string, allowDelimited?: boolean) =>
      previewLocalFileAsync(root, path, allowDelimited),
    open: (root: string, path: string) => openLocalPathAsync(root, path),
    write: (root: string, path: string, content: string) => writeLocalFile(root, path, content)
  },
  {
    name: 'mock SSH',
    preview: (root: string, path: string, allowDelimited?: boolean) =>
      previewRemoteFileAsync('delimited-fixture', root, path, allowDelimited),
    open: (root: string, path: string) => openRemotePath('delimited-fixture', root, path),
    write: (root: string, path: string, content: string) => writeRemoteFile('delimited-fixture', root, path, content)
  }
]

describe.each(targets)('$name delimited-file previews', target => {
  it('reads CSV and uppercase TSV past 1 MiB when opted in, including through open', async () => {
    const { project } = fixture()
    const content = 'field,value\n'.repeat(90_000)
    expect(Buffer.byteLength(content)).toBeGreaterThan(MIB)
    writeFileSync(join(project, 'data.csv'), content)
    writeFileSync(join(project, 'DATA.TSV'), content)

    const csv = await target.preview(project, 'data.csv', true)
    const tsv = await target.preview(project, 'DATA.TSV', true)
    const opened = await target.open(project, 'data.csv')

    expect(csv.content).toBe(content)
    expect(csv.truncated).toBe(false)
    expect(csv.readOnly).toBe(true)
    expect(tsv.content).toBe(content)
    expect(tsv.truncated).toBe(false)
    expect(tsv.readOnly).toBe(true)
    expect(opened.preview?.content).toBe(content)
    expect(opened.preview?.truncated).toBe(false)
    expect(opened.preview?.readOnly).toBe(true)
  })

  it('keeps small CSV editable and applies the 25 MiB ceiling to large CSV', async () => {
    const { project } = fixture()
    const small = 'name,value\nAda,1\n'
    writeFileSync(join(project, 'small.csv'), small)
    writeFileSync(join(project, 'large.csv'), Buffer.alloc(CSV_PREVIEW_LIMIT + 1, 65))

    const smallPreview = await target.preview(project, 'small.csv', true)
    const largePreview = await target.preview(project, 'large.csv', true)

    expect(smallPreview.content).toBe(small)
    expect(smallPreview.readOnly).not.toBe(true)
    expect(largePreview.content).toHaveLength(CSV_PREVIEW_LIMIT)
    expect(largePreview.truncated).toBe(true)
    expect(largePreview.readOnly).toBe(true)
  })

  it('keeps ordinary text and default CSV previews at 1 MiB and preserves write limits', async () => {
    const { project } = fixture()
    const large = Buffer.alloc(MIB + 1, 65)
    writeFileSync(join(project, 'notes.txt'), large)
    writeFileSync(join(project, 'default.csv'), large)

    const text = await target.preview(project, 'notes.txt')
    const csv = await target.preview(project, 'default.csv')

    expect(text.content).toHaveLength(MIB)
    expect(text.truncated).toBe(true)
    expect(text.readOnly).not.toBe(true)
    expect(csv.content).toHaveLength(MIB)
    expect(csv.truncated).toBe(true)
    expect(csv.readOnly).not.toBe(true)
    expect(() => target.write(project, 'notes.txt', 'x'.repeat(MIB + 1))).toThrow()
    expect(() => target.write(project, 'default.csv', 'x'.repeat(MIB + 1))).toThrow()
  })
})

it('transfers a 7 MiB mock-SSH CSV without exceeding the base64 response cap', async () => {
  const { project } = fixture()
  const content = Buffer.alloc(7 * MIB, 81)
  writeFileSync(join(project, 'report.csv'), content)

  const preview = await previewRemoteFileAsync('delimited-fixture', project, 'report.csv', true)

  expect(Buffer.byteLength(preview.content)).toBe(content.length)
  expect(preview.content).toBe(content.toString('utf8'))
  expect(preview.truncated).toBe(false)
  expect(preview.readOnly).toBe(true)
})
