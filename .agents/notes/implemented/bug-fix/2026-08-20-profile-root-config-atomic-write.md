# Agent Note: Replace the profile root config instead of truncating it

Status: implemented

English | [中文](2026-08-20-profile-root-config-atomic-write.zh.md)

## Problem

`prepareProfile` restores the profile root config on every boot, because the Loader's tree write-back can persist composed rows into that file and the next boot would then duplicate every bundle insert. It did so with a plain `writeFileSync`: the same inode, truncated and then rewritten.

A second process booting the same profile can open the file inside that window. It reads an empty document, fails to validate the config, and dies in the loader — while the file on disk is intact again a moment later, so nothing survives to explain the failure. Reported in [discussion #441](https://github.com/deepseek-ai/deepseek-harness/discussions/441), where two launches started together lost one about a third of the time; sampling the file at 1 ms could not catch the window, which is sub-millisecond.

Scheduled work is the common way to hit this: a periodic job and an interactive launch on one profile need no coordination to overlap.

## Decision

`prepareProfile` calls `writeRootConfigIfChanged`, which reads the file first and returns when the content already matches. When it differs — an absent file, or one the Loader has written over — the replacement goes through `writeFileAtomicSync`.

Both properties hold together. A boot that changes nothing performs no write, so the truncate window does not exist on the ordinary path. A file that has been written over still differs, so it is still restored, and the invariant the unconditional rewrite existed for is unchanged.

`writeFileAtomicSync` is a new synchronous sibling in `@deepseek-ai/dsh-atomic-write`, with the same replacement guarantees as `writeFileAtomic`: a random-suffix temp sibling opened with exclusive create, the caller's permission bits on the fresh inode, a rename commit, and the temp removed on failure. It exists because process boot writes its config before the event loop carries any work; making that path async would spread through every caller of the boot sequence for no behavioural gain.

The root config is not secret, so the call states `mode: 0o644` — what the previous default `writeFileSync` produced under a typical umask, rather than a narrowing.

## Alternatives considered

**Write only when the file is absent**, as `initProfile` does for `cordis.patch.yml` and `pnpm-workspace.yaml`. This is the shape suggested in the discussion and it does close the window, but it drops the reason the rewrite exists: a file the Loader has baked composed rows into would be left in place, and every bundle insert would duplicate on the next boot. Comparing content costs one read and keeps both properties.

**Serialize boots with a lock.** `withFileLock` is already available. It would work, but it makes every launch pay coordination for a write that almost never needs to happen, and it leaves the truncate in place for whoever holds the lock. Users can and do apply this externally as a workaround; it is not the right shape for the fix.

**Hand-roll the replacement in `profile-boot.ts`.** Rejected as duplicated logic that the clone-detection gate would flag, and that would drift from the async version's guarantees.

## Testing

`packages/util/atomic-write/tests/atomic-write.spec.ts` covers `writeFileAtomicSync` on the same paths as its async sibling: creation with parents and exact mode, replacement narrowing a wider-permission file, replacing a symlinked target rather than writing through it, `dirMode` on created parents, and no temp sibling left behind when the rename fails.

`apps/cli/tests/profile-root-config.spec.ts` covers the comparison: creation when absent, an unchanged inode and mtime when the content already matches, restoration when the file holds baked rows, a changed inode proving the update arrived by rename rather than truncation, and a clean directory afterwards.

## Consequences

The ordinary boot now performs one read instead of one write. Concurrent launches of one profile no longer need external serialization, and a `--patch` overlay or a config dump racing a boot cannot observe a half-written root.

`@deepseek-ai/dsh-atomic-write` gains a synchronous export, so the package now has two entry points into the same replacement protocol and both must keep their guarantees aligned; the sync version carries the async version's `TODO(settings-atomic-durability)` by reference rather than repeating it, since fsync remains out of scope for both.

A caller that wants the file rewritten unconditionally no longer has one; nothing in the tree wanted that, and the invariant it was standing in for is now stated where it is enforced.
