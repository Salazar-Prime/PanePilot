import { describe, expect, it } from 'vitest'
import { fileLanguage } from '../src/renderer/src/lib/fileLanguage'

describe('source language selection', () => {
  it.each([
    ['src/App.TSX', 'typescript', 'typescript'],
    ['types.d.mts', 'typescript', 'typescript'],
    ['index.cjs', 'javascript', 'javascript'],
    ['tests/test.py', 'python', 'python'],
    ['src/engine.hpp', 'cpp', 'cpp'],
    ['Paper/Main.TeX', 'latex', 'latex'],
    ['.latexmkrc', 'perl', 'perl'],
    ['guide.markdown', 'markdown', 'markdown'],
    ['index.htm', 'xml', 'html'],
    ['src/App.swift', 'swift', 'swift'],
    ['src/Bridge.mm', 'objectivec', 'objective-c'],
    ['.github/workflows/build.yml', 'yaml', 'yaml'],
    ['data.jsonl', 'json', 'json'],
    ['.env.local', 'ini', 'ini'],
    ['pyproject.toml', 'ini', 'ini'],
    ['.zshrc', 'bash', 'shell'],
    ['scripts/install.sh', 'bash', 'shell'],
    ['containers/Dockerfile.dev', 'dockerfile', 'dockerfile'],
    ['Makefile', 'makefile', 'plaintext'],
    ['CMakeLists.txt', 'cmake', 'plaintext']
  ])('maps %s for the browser and the Files editor', (path, grammar, monaco) => {
    expect(fileLanguage(path)).toMatchObject({ grammar, monaco })
  })

  it('uses interpreter lines for scripts and keeps a recognized extension authoritative', () => {
    expect(fileLanguage('/bin/build', '#!/usr/bin/env -S python3 -u\n')?.grammar).toBe('python')
    expect(fileLanguage('test', '#!/bin/bash\n')?.grammar).toBe('bash')
    expect(fileLanguage('run', '#!/usr/local/bin/node\n')?.grammar).toBe('javascript')
    expect(fileLanguage('file.js', '#!/usr/bin/env python3\n')?.grammar).toBe('javascript')
    expect(fileLanguage('script', '#!/bin/echo node\n')).toBeUndefined()
  })

  it('keeps unknown files as plain text even if their names or contents look like code', () => {
    for (const path of ['src.py/README', 'package.txt', 'file.constructor', 'file.__proto__', 'ts', 'notes.log']) {
      expect(fileLanguage(path, 'const value = "<div>"')).toBeUndefined()
    }
  })
})
