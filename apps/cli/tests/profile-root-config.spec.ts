import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writeRootConfigIfChanged } from '../src/profile-boot.ts'

const directories: string[] = []

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-profile-root-'))
  directories.push(dir)
  return dir
}

afterEach(() => {
  while (directories.length > 0) rmSync(directories.pop()!, { recursive: true, force: true })
})

describe('root config write', () => {
  it('creates the file when it is absent', () => {
    const path = join(scratch(), 'cordis.yml')
    writeRootConfigIfChanged(path, 'root\n')
    expect(readFileSync(path, 'utf8')).toBe('root\n')
  })

  it('does not touch a file whose content already matches', () => {
    const path = join(scratch(), 'cordis.yml')
    writeRootConfigIfChanged(path, 'root\n')
    const before = statSync(path)

    writeRootConfigIfChanged(path, 'root\n')
    const after = statSync(path)

    // Same inode and mtime: the ordinary boot performs no write at all, so
    // there is no truncate window for a concurrent reader to fall into.
    expect(after.ino).toBe(before.ino)
    expect(after.mtimeMs).toBe(before.mtimeMs)
  })

  it('still rewrites a file the Loader has baked composed rows into', () => {
    const path = join(scratch(), 'cordis.yml')
    writeFileSync(path, '- id: baked\n  name: some-plugin\n')

    writeRootConfigIfChanged(path, 'root\n')

    // The unconditional rewrite exists to stop baked-in rows duplicating every
    // bundle insert on the next boot. Comparing content keeps that guarantee —
    // skipping the write merely because the file exists would not.
    expect(readFileSync(path, 'utf8')).toBe('root\n')
  })

  it('replaces rather than truncates, so a reader never sees a partial file', () => {
    const path = join(scratch(), 'cordis.yml')
    writeFileSync(path, 'stale\n')
    const before = statSync(path)

    writeRootConfigIfChanged(path, 'root\n')
    const after = statSync(path)

    // A new inode means the update arrived via rename, which is atomic within a
    // directory: a concurrent open sees either the whole old file or the whole
    // new one, never the empty middle of a truncate-then-write.
    expect(after.ino).not.toBe(before.ino)
    expect(readFileSync(path, 'utf8')).toBe('root\n')
  })

  it('leaves no temporary files behind', () => {
    const dir = scratch()
    const path = join(dir, 'cordis.yml')
    writeRootConfigIfChanged(path, 'one\n')
    writeRootConfigIfChanged(path, 'two\n')
    writeRootConfigIfChanged(path, 'two\n')
    expect(readFileSync(path, 'utf8')).toBe('two\n')
    // The reported failure mode next door was a fixed-name temporary two
    // processes fought over, so assert the directory is clean rather than
    // trusting the happy path.
    expect(readdirSync(dir)).toEqual(['cordis.yml'])
  })
})
