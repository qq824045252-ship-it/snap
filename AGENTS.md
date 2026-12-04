# AGENTS.md

给在本仓库（nshsnap 原生版）里干活的 agent / 人的硬性约定。

本仓库是从 nshsnap 仓库的 `native/` 拆出来的独立仓库，提交历史保留；下面所有命令都在
**仓库根目录**执行（以前那些 `native\...` 前缀现在都不需要了）。

## 1. nsh 工程一律用原生 cargo，不要 fork 的那个

本机 `PATH` 上的 `cargo` 不是官方 cargo，而是 fork：

```console
$ cargo --version
cargo 1.102.0 (b5c018a28 2026-12-01) (huacnlee/cargo 0.103.0-2, https://huacnlee.github.io/cargo/)
```

**所有 nsh / Rust 构建（`check`、`build`、`test`、`clippy`，以及 `nsh run` / `nsh build`
背后的那次编译）都必须用 rustup 工具链里的官方 cargo**：

```console
$ rustup run 1.97.1-x86_64-pc-windows-msvc cargo --version
cargo 1.97.1 (c980f4866 2026-06-30)

# 等价写法（同一个 exe）：
$ "$(rustup which cargo)" --version
```

所以构建这样写：

```bash
rustup run 1.97.1-x86_64-pc-windows-msvc cargo check --offline \
  --manifest-path ext/nshsnap-native/Cargo.toml
```

上面这条已在本机实测通过（`ext/nshsnap-native`，独立 `CARGO_TARGET_DIR`，离线，首建约 1 分钟）。

**不行的写法**（都会落到 fork 上，别用）：

- `cargo ...` —— 就是 fork。
- `cargo +1.97.1 ...` —— fork 不认 `+toolchain`，仍然跑 fork 本体。
- 把 `cargo.rustup.exe` 复制/改名成 `cargo-native.exe` 之类的代理 —— rustup 会拒绝对不上名字的代理。

## 2. 两套 cargo 不要共用 target 目录

- 官方 cargo 用 crate 自己的 `target/`，或另设 `CARGO_TARGET_DIR`；不要指到 fork 用的
  `~/.cargo/targets/...`，两套 rustc 版本不同会直接 `E0514`（incompatible rustc/rustdoc）。
- `CARGO_TARGET_DIR` 必须写 **Windows 风格**路径（`C:\tmp\nsh-target`）。写 POSIX 风格
  （`/c/tmp/nsh-target`）会被当成相对路径，在盘符根下建出 `C:\c\Users\...` 这种垃圾目录，
  验证完记得删掉。

## 3. `nsh` 的命令：PATH 首位必须是官方 cargo

`nsh` 自己也是拿 `PATH` 上的 `cargo` 去编宿主的，所以默认会落到 fork 上，报一串
`E0463 can't find crate`。把 rustup 工具链的 bin 目录放到 PATH 最前面，`nsh` 就正常了
（本机实测）：

```powershell
$env:PATH = "$(Split-Path (rustup which cargo));$env:PATH"
nsh test                        # 原生与界面用例全过
nsh build -o .nsh\out           # 界面 bundle，增量约 1 秒
nsh package --target windows -o .nsh\dist
```

`nsh run` 仍然不要用：它会先起 dev server、再编自己的宿主并失败退出，server 随之消失。
跑窗口用 `run.cmd`，打交付包用 `build.cmd`（见第 4 条）。

## 4. 出交付二进制一律走 `build.cmd`，地址固定

```bat
build.cmd              :: 关掉在跑的窗口 → nsh package → 覆盖 dist\nshsnap-win64 → 打 zip
build.cmd -NoClose     :: 不关窗口（exe 被占用时复制会失败）
```

| 产物 | 地址 |
| --- | --- |
| 打包原始输出 | `.nsh\dist\nshsnap\`（`nshsnap.exe` + `nsh\`） |
| 交付副本 | `dist\nshsnap-win64\`（同结构） |
| 整包 | `dist\nshsnap-win64.zip`（`dist/` 在 `.gitignore` 里，不进仓库） |

三条踩过的坑，别重犯：

- `nsh package` 必须带 `-o .nsh\dist`；不带会写到 `.nsh\out`，和开发用的 bundle 混在一起。
- exe 被在跑的窗口占用时**复制会失败**，所以脚本默认先关窗口；只更新 `nsh\` 里的 bundle 不算打完包。
- 交付目录里的 `nsh\` 要先删再拷，否则改名/删掉的资源会留在里面。
