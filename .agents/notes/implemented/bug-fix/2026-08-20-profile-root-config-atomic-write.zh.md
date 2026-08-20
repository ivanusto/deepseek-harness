# Agent Note: 替换而非截断 profile 根配置

Status: implemented

[English](2026-08-20-profile-root-config-atomic-write.md) | 中文

## 问题

`prepareProfile` 在每次启动时恢复 profile 根配置，因为 Loader 的树写回会把组合后的行持久化进该文件，下一次启动就会重复插入每个 bundle。它此前用的是普通 `writeFileSync`：同一 inode，先截断再重写。

另一个进程启动同一 profile 时可能正好在这个窗口内打开该文件。它读到空文档、配置校验失败、死在 loader 里——而磁盘上的文件片刻之后又完好如初，因此没有任何痕迹可以解释这次失败。此问题报告于 [discussion #441](https://github.com/deepseek-ai/deepseek-harness/discussions/441)：两个实例同时启动时，约三次会丢掉一次；以 1 毫秒采样该文件抓不到这个窗口，因为它在亚毫秒级。

定时任务是最常见的触发方式：周期性作业与交互式启动落在同一个 profile 上，无需任何协调就会重叠。

## 决策

`prepareProfile` 改为调用 `writeRootConfigIfChanged`：先读取文件，内容已经一致就直接返回。内容不同时——文件不存在，或已被 Loader 写过——替换走 `writeFileAtomicSync`。

两个性质因此同时成立。没有变化的启动完全不写，普通路径上不存在截断窗口。被写过的文件仍然不同，因此仍然会被恢复，无条件重写原本要守的不变量没有改变。

`writeFileAtomicSync` 是 `@deepseek-ai/dsh-atomic-write` 中新增的同步版本，替换保证与 `writeFileAtomic` 相同：以独占创建打开的随机后缀临时兄弟文件、调用方指定的权限位落在新 inode 上、rename 提交、失败时删除临时文件。之所以需要它，是因为进程启动在事件循环承载任何工作之前就要写配置；把那条路径改成异步会扩散到启动序列的每一个调用方，而行为上毫无收益。

根配置并非机密，因此调用处明写 `mode: 0o644`——即此前默认 `writeFileSync` 在常见 umask 下产生的权限，而不是收紧。

## 备选方案

**仅在文件不存在时写入**，即 `initProfile` 对 `cordis.patch.yml` 与 `pnpm-workspace.yaml` 的做法。这是讨论串中建议的形状，确实能关掉窗口，但它丢掉了重写存在的理由：被 Loader 写入过组合行的文件会被原样保留，下一次启动每个 bundle 插入都会重复。比较内容只多一次读取，两个性质都能保住。

**用锁串行化启动。** `withFileLock` 已经可用。它能工作，但会让每一次启动都为一个几乎从不需要发生的写入付出协调成本，而且对持锁者而言截断依然存在。用户确实可以在外部这样绕过；但它不是修复该有的形状。

**在 `profile-boot.ts` 里自己实现一份替换逻辑。** 因重复逻辑而否决——克隆检测门禁会标记它，而且会与异步版本的保证逐渐脱节。

## 测试

`packages/util/atomic-write/tests/atomic-write.spec.ts` 对 `writeFileAtomicSync` 覆盖与其异步版本相同的路径：连同父目录创建并落在精确权限上、替换时把权限更宽的文件收紧、替换符号链接目标本身而非写穿到被指向文件、创建父目录时应用 `dirMode`、以及 rename 失败时不留下临时兄弟文件。

`apps/cli/tests/profile-root-config.spec.ts` 覆盖比较逻辑：文件不存在时创建、内容一致时 inode 与 mtime 均不变、文件中已有被写入的行时恢复、inode 改变证明更新经由 rename 而非截断、以及事后目录干净。

## 影响

普通启动现在是一次读取而非一次写入。同一 profile 的并发启动不再需要外部串行化，`--patch` 覆盖层或配置转储与启动竞争时也不会观察到写了一半的根配置。

`@deepseek-ai/dsh-atomic-write` 多了一个同步导出，因此该包现在有两个入口通向同一套替换协议，两者的保证必须保持一致；同步版本以引用方式沿用异步版本的 `TODO(settings-atomic-durability)` 而非重复它，因为 fsync 对两者都仍在范围之外。

想要无条件重写该文件的调用方不再有对应 API；树中没有任何地方需要它，而它原本代表的不变量现在写在真正执行它的地方。
