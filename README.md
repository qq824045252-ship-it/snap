# nshsnap · NSH 原生版

仓库根目录是网页版（Vite + React）。这里是用 [NSH](https://nsh.dev) 重写的原生版：TSX 界面 + Rust 扩展，
一个 `nsh` 命令跑起来，窗口是系统自己的 Win32 窗口。

## 跑起来

```bash
cd native
nsh run --target windows     # 或直接 nsh run（本机默认后端）
```

首次运行会编译 Rust 扩展和 Windows 开发宿主，约 5–9 分钟；之后增量 1–6 秒。构建走本机的 cargo（huacnlee/cargo，`nsh` 文档推荐的那个）。

> [!WARNING]
> 本机现状：`nsh run --target windows` 的宿主编译会挂在 `nsh-engine`，报 6 个 `can't find crate`（`nsh_core`、`nsh_js`、`windows`、`ureq`、`oxc_sourcemap`、`nsh_package`）。
> 日志开头是 cargo 自己的提示：
>
> ```
> warning: ignoring the configured target directory (--target-dir, CARGO_TARGET_DIR, build.target-dir); this cargo always uses `./target`
> ```
>
> 也就是 `nsh` 传的 `--target-dir` 被忽略，宿主依赖产物与 `--extern` 期望的位置对不上。这是 cargo 与 nsh 之间的交接问题，修法待定，别当成应用的 bug。

## 目录

| 路径 | 说明 |
| --- | --- |
| `App.tsx` | 入口：一个 `Window`，里面是顶栏、图库、画布、工具条 |
| `src/state.ts` | 全部状态与动作（信号、图库、标注历史、缩放平移、OCR 状态、提示） |
| `src/draw.ts` | 一个绘制函数同时服务屏幕与导出：图片、标注、草稿、OCR 高亮、选区 |
| `src/io.ts` | 打开图片、截屏、本地 OCR、导出 PNG / txt、剪贴板 |
| `src/components/` | `TopBar`、`Gallery`、`Stage`、`Toolbar`、`Chip` |
| `ext/nshsnap-native/` | Rust 扩展（nshm）：`Ocr.recognize` 与 `Screen.capture`，通过 nsh.json 的 `dependencies` 挂在 App 上 |
| `ext/nshsnap-native/models/` | ocrs 的两个 `.rten` 模型，`include_bytes!` 编进二进制，运行时不联网 |

## 功能

- 看图：适应窗口、1:1、滚轮缩放（以指针为锚点）、拖动平移、90° 旋转、图库切换。
- 标注：箭头 / 矩形 / 椭圆 / 画笔 / 高亮 / 序号 / 文字，六种颜色，线宽可调，撤销 / 重做 / 清空。
  标注按图片像素坐标存，缩放旋转不改数据，导出时按原图分辨率重绘。
- 纯本地 OCR：`ocrs` + `rten`，模型编进二进制；支持整图或框选区域（`框选 OCR` → 拖框即识别）。
- 截屏：`xcap` 抓主显示器，加入图库后可直接框选 OCR。
- 导出：PNG 写入 `~/Pictures/nshsnap/`，OCR 文本写入同名 `.txt`，图像或文字可进剪贴板。

## nsh.json 里的能力声明

声明了 `capabilities` 之后应用只能做列表里的事，所以这些都要在：

```json
"capabilities": {
  "application": true,
  "windows": true,
  "homeDir": true,
  "clipboard": true,
  "picker": true,
  "fs": { "read": ["${homeDir}"], "write": ["${homeDir}"] }
}
```

少 `application` 的话主窗口、菜单、退出都不会授予（日志会提示），少 `fs.write` 则保存 PNG 报
`filesystem write of ... is not granted`。

## 验证到哪一步

已验证（Windows，1280×840 窗口，`nsh check` 通过）：

- 窗口打开，图库两张示例图，选中即适应窗口（68%）。
- 整图 OCR 跑通，`ocrs` 返回结果，状态显示「识别 N 行」。
- 保存 PNG 落盘成功：`~/Pictures/nshsnap/studio_desk_nshsnap_20261201-154927.png`，PNG 头合法、尺寸 1376×768 与原图一致。
- `nsh test`：测试文件已改写为本应用的断言，但完整跑通尚未确认（见根目录 `RUN_NOTES.md`）。

未验证 / 已知欠缺：

- 「标注」模式切换在真实窗口里点了没反应（headless 测试未跑完），标注工具、撤销重做只在代码层面完成。
- 框选 OCR 的拖框交互、截屏按钮、剪贴板读写、文字标注的输入框都没在真实窗口里走过一遍。
- `nsh run --target web` 在本机不可用：wasm 目标需要 clang，本机没装。
- 马赛克 / 高斯模糊没有实现：Canvas 读不到像素（无 `getImageData`），要做需在 Rust 侧补。
