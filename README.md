# nshsnap · NSH 原生版

本仓库是用 [NSH](https://nsh.dev) 写的 nshsnap 原生版：TSX 界面 + Rust 扩展，
一个 `nsh` 命令跑起来，窗口是系统自己的 Win32 窗口。它原先在 nshsnap 仓库的 `native/`
目录里开发，2026-12 拆成独立仓库，提交历史一并保留。

## 跑起来

本机用 `run.cmd`（增量构建 + 启动，绕开下面那个宿主编译问题）：

```bat
run.cmd                  :: 变了才编，然后开窗口
run.cmd -Force           :: 无条件重编宿主和界面
run.cmd -NoBuild         :: 不编译，直接开现有产物
run.cmd -Close           :: 先关掉已经开着的窗口
run.cmd -WindowSize 1440x900 -Trace
```

它分两条腿增量，产物位置固定：

| 产物 | 谁编 | 位置 | 什么时候重编 |
| --- | --- | --- | --- |
| 宿主 exe | 官方 cargo，编 `.nsh/rust/windows-host` | `target/debug/nsh-app-nshsnap-native-windows-host.exe` | Rust 变了，约 16 秒 |
| 界面 bundle | `nsh build` | `.nsh/out/bundle.nshc`（旁边带 `assets` 里的样图） | TSX / 资源变了，约 40 秒 |

`nsh build` 每次都会顺手把 Rust 扩展重编一遍（不只是打包 TSX），所以改界面的等待时间由它决定。exe 单独跑的话必须带 bundle，双击不出窗口：

```bat
target\debug\nsh-app-nshsnap-native-windows-host.exe --bundle .nsh\out\bundle.nshc --name nshsnap --app-id dev.nshsnap.desktop
```

### 让 nsh 自己也用官方 cargo

`nsh` 会拿 PATH 上的 `cargo`（本机是 fork）去编宿主，于是报 E0463。把 rustup 工具链的 bin
目录放到 PATH 最前面，`nsh` 就拿到官方 cargo，`test` / `build` / `package` 都正常：

```powershell
$env:PATH = "$(Split-Path (rustup which cargo));$env:PATH"
nsh test                          # 26 个用例通过（15 个界面 + 11 个 Rust；剪贴板写图回归默认 skip）
nsh build -o .nsh\out             # 增量约 1 秒
nsh package --target windows -o .nsh\dist
```

`nsh run` 仍然别用：它会先起 dev server 再编自己的宿主并失败退出（见下面的警告），跑窗口还是 `run.cmd`。

### 打一个带图标、单实例的包

`nsh package --target windows` 用预编译 runtime，把 `nsh.json` 的 `icon` 嵌进 exe：

```bat
:: 产物：.nsh\dist\nshsnap\nshsnap.exe（图标已嵌）+ .nsh\dist\nshsnap\nsh\{bundle.nshc,app.json,icon.ico}
nsh package --target windows -o .nsh\dist
```

`singleInstance` 是 `nsh-windows-app` 从 `app.json` 读的，而 `nsh build` 只往 `app.json` 里写 `id`，
所以**只有打包后的 exe 才有单实例**；`run.cmd` 跑的开发宿主（`nsh-windows-host`）没有这个逻辑，
重复启动会开第二个进程。要验证/使用单实例，就跑 `.nsh\dist\nshsnap\nshsnap.exe`。

想回到 nsh 官方流程就是下面这条，本机目前跑不通，原因见下面的警告：

```bash
cd native
nsh run --target windows     # 或直接 nsh run（本机默认后端）
```

首次运行会编译 Rust 扩展和 Windows 开发宿主，约 5–9 分钟（内嵌了 31 MB 模型，首次编译会再慢一些）；之后增量 1–6 秒。构建走本机的 cargo（huacnlee/cargo，`nsh` 文档推荐的那个）。

> [!NOTE]
> **构建期**要联网一次：`ort` 会下载 ONNX Runtime 的二进制（本机落在
> `%LOCALAPPDATA%\ort.pyke.io\dfbin\`，`onnxruntime.lib` 随后静态链进 exe）。
> 这一步做完之后，模型、字表、ONNX Runtime 全在二进制里，**运行期不需要网络，也不需要额外的 DLL**。

> [!WARNING]
> 本机现状：`nsh run --target windows` 的宿主编译会挂在 `nsh-engine`，报 6 个 `can't find crate`（`nsh_core`、`nsh_js`、`windows`、`ureq`、`oxc_sourcemap`、`nsh_package`）。
> 日志开头是 cargo 自己的提示：
>
> ```
> warning: ignoring the configured target directory (--target-dir, CARGO_TARGET_DIR, build.target-dir); this cargo always uses `./target`
> ```
>
> 也就是 `nsh` 传的 `--target-dir` 被忽略，宿主依赖产物与 `--extern` 期望的位置对不上。这是 cargo 与 nsh 之间的交接问题，修法待定，别当成应用的 bug。
>
> 另外实测（2026-12-02）：`nsh run` 会**先**起 dev server、把 TSX 编译好（`• Windows (VIVION) connected`），
> 然后才去编它自己的宿主并失败退出，server 随之消失。所以「手动起 server + `--dev-server ws://…` 拿热重载」
> 这条路也走不通，只能用 `run.cmd` 的静态 bundle。

## 目录

| 路径 | 说明 |
| --- | --- |
| `App.tsx` | 入口：一个 `Window`，里面是顶栏、图库、画布、工具条 |
| `src/state.ts` | 全部状态与动作（信号、图库、标注历史、缩放平移、OCR 状态、提示） |
| `src/draw.ts` | 一个绘制函数同时服务屏幕与导出：图片、标注、草稿、OCR 高亮、选区 |
| `src/io.ts` | 打开图片、截屏、本地 OCR、导出 PNG / txt、写图到剪贴板 |
| `src/clipboard.ts` | 托盘的剪贴板文字历史（轮询、去重、上限 10 条、持久化到 `Storage`） |
| `src/update.ts` | 应用内更新：`nsh/updater` 的检查、下载、重启安装 / 退出时安装状态与动作 |
| `src/fx.ts` | 马赛克 / 高斯模糊贴片缓存：`ImageFx.captureRegionFx/imageRegionFx` 按标注 id 缓存 PNG 贴片，`compose` 走 Rust 合成 |
| `src/capture.ts` | 截图覆层用到的合成与动作：裁选区 + 画标注、选区 OCR、复制、保存 |
| `src/scrollshot.ts` | 长截图（滚动截图）的取帧循环：藏覆层、滚一次、等画面停住、拼一帧、结束时入库 |
| `src/components/` | `TopBar`、`Gallery`、`Stage`、`Toolbar`、`CaptureOverlay`、`CaptureToolbar`、`icons`、`Chip` |
| `ext/nshsnap-native/` | Rust 扩展（nshm）：`Ocr.recognize`、`Screen.capture`、`Folder.*` 与 `ClipboardImage.write`，通过 nsh.json 的 `dependencies` 挂在 App 上 |
| `ext/nshsnap-native/src/clipboard_image.rs` | 剪贴板多格式写图（`CF_DIBV5` / `CF_DIB` / `PNG`），见下面「剪贴板」一节 |
| `ext/nshsnap-native/src/scroll_shot.rs` | 长截图的原生一半：`ScrollShot.begin/scroll/stable/step/finish`、滚轮注入与逐帧拼接（行签名对齐） |
| `ext/nshsnap-native/src/image_fx.rs` | 真实像素打码与合成：像素块均值马赛克、3-pass 盒式模糊、`ImageFx.captureRegionFx/imageRegionFx/compose/releaseImage` |
| `ext/nshsnap-native/models/` | PP-OCRv6 Small 的两个 `.onnx`（det 9.88 MB、rec 21.2 MB）与 `ppocrv6_dict.txt`，`include_bytes!` / `include_str!` 编进二进制；来源、校验值与许可见 [`models/NOTICE.md`](ext/nshsnap-native/models/NOTICE.md) |

## 功能

- 看图：适应窗口、1:1、滚轮缩放（以指针为锚点）、拖动平移、90° 旋转、图库切换。
  画面本身用 `<Image>` 视图铺，标注/框选用一层透明 Canvas 叠在上面：nsh 的图片管线在
  缩到一半以下时会切到 `HIGH_QUALITY_CUBIC`（近似 mipmap），而 Canvas 的 `drawImage`
  只有 `LINEAR`，2560 宽的截图缩到 45% 会糊字。导出仍走 Canvas 按原像素重绘。
- 标注：箭头 / 矩形 / 椭圆 / 画笔 / 高亮 / 序号 / 圆点 / 文字，六种颜色，线宽可调，撤销 / 重做 / 清空。
  每种工具都有常用预设：箭头 直线 / 箭头 / 双向箭头 / 虚线 / 虚线箭头，矩形 空心 / 实心 / 虚线，
  椭圆 空心 / 实心，画笔 实色 / 半透明，高亮 笔刷 / 色块，马赛克 / 高斯模糊，圆点 小 / 中 / 大，文字 小 / 中 / 大字号。
  马赛克与模糊是真实打码：Rust 的 `ImageFx` 按标注区域计算像素马赛克 / 盒式高斯模糊贴片（主窗口按 itemId 缓存解码图，截屏直读帧槽），
  Canvas 直接贴回；导出时 `ImageFx.compose` 在 Rust 里打码 + 叠矢量层 + 旋转，预览与导出同一套像素运算。
- 主题：接入 `nsh-omarchy` 0.5.0，`nsh.json` 指定 `themes/omarchy.json`；`Omarchy.followSystem()` + `onChange`
  跟随系统主题，顶栏 / 设置弹窗 / 更新面板 / 图库 / Toast 用 nsh-omarchy 组件与 token（`bg-background` / `bg-surface` /
  `border-border` 等），画布与截屏覆层保留自绘并用 `token()` 取主题色。
  预设存在每条标注的 `preset` 上，截图覆层和主窗口标注器共用同一套。
  标注按图片像素坐标存，缩放旋转不改数据，导出时按原图分辨率重绘。
- 纯本地 OCR：`oar-ocr` + PP-OCRv6 Small（ONNX Runtime，静态链进 exe），模型和字表都编进二进制；
  支持整图或框选区域（`框选 OCR` → 拖框即识别），识别结果直接进剪贴板。
- 截屏：点「截图」时主窗口先隐藏，`xcap` 抓主显示器的同时枚举桌面上可见窗口
  （按 Z 序、排除自己与桌面外壳、按 DPI 折算成截屏像素坐标；Linux/Wayland 下
  `xcap` 看不到原生 Wayland 窗口，Hyprland 会话改走 `hyprctl` 读取 clients/monitors，
  只保留当前显示器活动工作区的窗口，按焦点历史排 Z 序，X11 仍用 `xcap`），然后在无边框全屏覆层里选：
  悬停高亮窗口、单击选中该窗口、拖出自定义区域。选区确定后**工具条贴着选区出现**
  （默认在选区下方；下方放不下就翻到上方，两边都不够才钉在屏幕底边），左边与选区对齐、
  永远在屏幕内。工具条是**一行图标**：箭头 / 矩形 / 椭圆 / 画笔 / 高亮 / 序号 / 文字、
  撤销 / 重做 / 清空，再接 `去标注`、`重选`、`框选 OCR`、`长截图`、`复制`、`保存`、`取消`；
  **属性行在工具行下面一行**，内容跟着当前工具走：先是当前工具的预设，再是颜色，最后是线宽
  （文字工具最前面多一个「文字内容」输入框，字号预设代替线宽；序号工具多一个序号重置）。
  都在同一行里，所以工具条高度恒定。图标不是图片资源，而是 `src/components/icons.ts` 用 Canvas
  按状态自绘的线条（选中的图标在浅蓝底上转成深色、禁用变灰），所以没有一套套图要维护；
  按钮没有悬停文字标签——工具条是按自身尺寸决定贴哪一侧的，任何只在悬停时出现的内容
  都会让它忽上忽下地跳，名字只留给无障碍（`accessibilityLabel`）。
  标注直接画在选区里（按屏幕像素存，裁切时平移）。`框选 OCR` 是模式：点它之后**所有工具取消选中**，
  在选区里拖一个小框就识别那块文字并复制，识别完仍留在该模式，可以接着拖下一个框；
  点任一工具就退出该模式。`复制` 会先合成「选区 + 标注」再进剪贴板，
  `保存` 落 `~/Pictures/nshsnap/`，两者都会把这张图留在「截图」分组；`去标注` 带着已有标注进主窗口标注器。
   `Enter` 复制（没有选区就整屏）；`Esc` 或工具条的 `取消` 才退出，右键不退出（只吞掉事件）。
  结果进「截图」分组。
- 长截图（滚动截图）：选区定了之后点工具条上的 `长截图`（就在 `框选 OCR` 与 `复制` 之间）。
  覆层先退出屏幕，选区旁边留一个 WeChat 风格的实时预览面板（放在选区外，不挡滚轮和点击），
  用户自己滚动内容；原生侧每 65ms 抓一次选区，用**行签名**和上一帧对齐，只把新出现的那一段
  接到长图后面，所以浏览器那种带缓动的平滑滚动不会把帧截在动画中间。选区顶部/底部一直不动的
  横条（聊天输入框、页脚工具条）只留一次；往回滚也不会重复拼接。长图最高 24000px。
  点面板里的 `完成` 结束（运行中的全局截图热键也会结束）：拼好的图写进
  `~/Pictures/nshsnap/longshot_nshsnap_<时间>.png`、留在「截图」分组，并同时写入剪贴板
  （`CF_DIBV5` / `CF_DIB` / `PNG`，微信 / QQ / Office / 浏览器都能直接 `Ctrl+V`）。
  **完成后不弹主窗口**：焦点留在刚才滚动的内容窗口，点完就能贴；结果和尺寸显示在仍停留片刻的
  侧栏里，复制失败的原因也一样显示。图库在后台入库，托盘图标可唤出主窗口查看。
  长图是重新截的原始像素：覆层里已经画好的标注不会带进去。
  要点：只能滚**鼠标指针所在窗口**里的内容，所以选区要框住会滚的那块内容区域；
  相邻两帧至少要有 30% 的纵向重叠，滚太快的页面会以 `nomatch` 收场（侧栏提示「滚太快了」）。
- **普通截图截完按 1:1 打开**（工具条的 `100%`），不自动缩进窗口——之前默认「适应窗口」，
  2560 宽的截图塞进 1300 的窗口就是 45%，屏幕上的清晰文字一进来就糊，这是最容易误判成
  「截图糊了」的地方。要整张看再点「适应」，其它图片（打开/导入的）仍然默认适应窗口。
- 全局截图快捷键：`Alt+A` 等同于点「截图」，应用在后台、窗口藏在托盘里也生效；若被别的
  软件占用，启动时自动回退到 `Ctrl+Shift+X`，两个都被占用就在托盘菜单里提示。从托盘快捷键唤起时
  窗口本来就是隐藏的，按 Esc 取消不会把主窗口弹出来打断手上的活。
  覆层要自己把前台拿过来（`Screen.focusOverlay`：先 `AttachThreadInput` 到前台线程再
  `SetForegroundWindow`，Windows 只认这一种），否则热键唤出的窗口没有键盘焦点，Enter/Esc 会落到
  下面的程序里。**不注册任何全局的 Enter**——那会把整个系统的回车键劫走。
  Linux / Wayland 没有应用自己抓键这回事：快捷键走 xdg-desktop-portal 的
  `GlobalShortcuts`，应用注册的 id 是 `<app id>:<快捷键>`（`dev.nshsnap.desktop:alt+a`，
  `hyprctl globalshortcuts` 能看到），按键要在合成器里派发给它才生效。Hyprland（Omarchy）
  在 `~/.config/hypr/bindings.lua` 写
  `o.bind("ALT + A", "nshsnap 截图", hl.dsp.global("dev.nshsnap.desktop:alt+a"))`，
  纯 Hyprland 配置里是 `bind = ALT, A, global, dev.nshsnap.desktop:alt+a`；改完 `hyprctl reload`。
- 后台常驻：点主窗口的 `×` 只是隐藏到系统托盘（`Application.setQuitMode("explicit")`），已加载的
  `oar-ocr` 引擎和图库都留在内存里，再唤出是秒开；真正退出要走托盘菜单的「退出 nshsnap」。
  托盘图标（`assets/tray.svg`，SVG 模板，跟随 Windows / macOS 深浅色任务栏）左键唤出并聚焦主窗口，
  右键菜单是「自定义截图 / 显示主窗口 / 剪贴板 ▸ / 开机自启动（勾选）/ 退出」。
  「剪贴板」展开是**最近复制过的文字历史**（最新在前，最多 10 条，单项只显示一行、过长截断），
  点其中一条就把它写回系统剪贴板（之后在哪都能 `Ctrl+V`），底部是「清空历史」；没有历史时
  第一行是灰掉的「（还没有复制过文字）」，清空项也置灰。历史**只收文字，不收图片**，存在
  `Storage` 的 `nshsnap.clipboardHistory.v1`，退出再启动还在。nsh 的剪贴板没有「变化」事件，
  所以用 900ms 轮询比对上一次的文本，只有真的变了才记一条；启动后第一次比对只记住当时的内容，
  不会把启动前复制的文字悄悄塞进历史。动作结果写在托盘提示上（6 秒后恢复原来的
  「后台常驻 / 长截图进度」），主窗口正好开着时另弹一条 toast；失败说原因，不静默。`nsh.json` 的
  `"singleInstance": true` 让重复启动只唤起已在跑的那个实例，不开第二个进程。
- 从系统直接打开图片：`nsh.json` 的 `fileTypes` 声明 png / jpg / jpeg / webp / bmp / gif。
  **打包版**每次启动会把自己注册进 Windows 的「打开方式」（`HKCU\Software\Classes\<ProgID>` 与各扩展名的
  `OpenWithProgids`），并补上 `RegisteredApplications` + `Capabilities\FileAssociations`，所以它也出现在
  「设置 → 默认应用」里；右键图片还有「用 nshsnap 打开」。双击或「打开方式」启动时，文件路径经
  `Application.on("openFiles")` 到达（已在跑时经 `secondInstance` 转交），应用按绝对路径读图并切到「图片」分页；
  同一个路径不会重复入列，只选中已有那张。`run.cmd` 的开发宿主（`target\debug`）**不注册**任何系统关联，
  避免关联指向会被覆盖的调试 exe。
  Windows 不允许程序静默改默认看图程序（`UserChoice` 有校验），所以顶栏给一个「设为默认看图」入口：
  有本地图片时打开系统的「打开方式」（勾选「始终使用」即可），否则打开「默认应用」页，由用户自己确认一次。
  已是默认时该位置显示「默认看图」。默认状态在窗口重新获得焦点时重新读取。
- 图片钉住：只有**散图**有钉住按钮——单独打开的图片（有文件路径）和「截图」栏里的截图。
  文件夹里的图片跟随文件夹，没有自己的钉住状态；钉住文件夹就是把整组保留。
  图标是 13px 的小图钉（Windows 用 `Segoe MDL2 Assets` 的 `E840`，未钉灰、已钉蓝，悬停显示
  「钉住 / 取消钉住」），不占文件名的地方。本地散图的路径写进 `Storage` 的
  `nshsnap.pinnedImages.v2`（`{ path, capture?, name? }`，兼容旧的 v1 纯路径列表）；截图钉住时先把
  PNG 复制到 app 数据目录的 `pinned/`，再记一条 `capture: true`。启动时按路径恢复：本地图回「图片」，
  截图回「截图」；取消钉住或删除截图会删掉副本。图库分栏是「图片 / 文件夹 / 截图」三栏（原来的
  「全部」去掉了）：散图、文件夹里的图、截图各归各的。
- 应用图标：`"icon": "assets/icon.png"`（1024² PNG），exe、任务栏和 Alt-Tab 用它。
- 导出：PNG 写入 `~/Pictures/nshsnap/`，OCR 文本写入同名 `.txt`，图像或文字可进剪贴板。

### 剪贴板

两条路是分开的：**图片**进出剪贴板走下面的多格式写图，**文字**走 nsh 自带的 `Clipboard.readText`
与 `Clipboard.writeText`（托盘「剪贴板 ▸」的历史列表，见 `src/clipboard.ts`）。历史只动文字，
不读也不写剪贴板里的图片。

Linux 上图片剪贴板走 `wl-copy --type image/png`（Wayland）或 `xclip -selection clipboard -t image/png -i`（X11），
`ClipboardImage.hasImage` 用 `wl-paste --list-types` / `xclip -t TARGETS -o` 判断；
后台剪贴板属主会继承管道，所以写入时子进程的 stderr/stdout 都接 `/dev/null`，只用 `wait()` 收退出码。
默认看图应用（`Shell`）在 Linux 写 `~/.local/share/applications/dev.nshsnap.desktop` 并调 `xdg-mime default`，
`xdg-mime query default` 读回哪些 MIME 已指向 nshsnap；长截图在 Linux/Wayland 不注入伪造滚轮，
面板提示“请手动滚动目标窗口”，靠现有 `Stitcher` 对齐与去重。

#### 图片：为什么不是 `Clipboard.writeImage`

复制图像走 `ext/nshsnap-native/src/clipboard_image.rs` 的 `ClipboardImage.write`，一次写入
`CF_DIBV5`、`CF_DIB` 和注册格式 `PNG`：

长截图在 `ScrollShot.finish()` 里直接用拼好的 `RgbImage` 写裸像素，省掉「Rust 编 PNG → JS →
再解码 PNG」这一趟；普通截图仍走 `ClipboardImage.write`。

- nsh 0.7–0.9 的 `Clipboard.writeImage` 在 Windows 上**只**写注册格式 `PNG`
  （`nsh-platform-windows` 的 `Command::SetClipboardImage`）。浏览器、截图工具、nsh 自己都认这个格式，
  但微信 / QQ / Office / 画图只读 `CF_DIB` 系，于是「复制图像」在这些软件里粘不出来——这就是原来那个 bug。
- **不写 `CF_BITMAP`**：GDI 位图属于写入进程，进程一退句柄就失效，而剪贴板仍然对外宣告这个格式；
  实测此时 `System.Windows.Forms.Clipboard.GetImage()` 返回 null（.NET 先要 "Bitmap"），
  不写它则同一调用能拿到正确像素。系统本来就会按需从 `CF_DIB` 生成 `CF_BITMAP`。
- 写入失败（剪贴板被占用）会重试约 20 次；普通截图的 TS 包装仍失败时回退到
  `Clipboard.writeImage`，至少浏览器/nsh 之间还能粘；长截图则在侧栏提示失败原因，
  落盘和图库不受影响。

## OCR 模型怎么进来

`ext/nshsnap-native/src/lib.rs` 里三行 `include_bytes!` / `include_str!` 把模型打成静态字节：

```rust
static PP_OCRV6_SMALL_DET: &[u8] = include_bytes!("../models/pp-ocrv6_small_det.onnx");
static PP_OCRV6_SMALL_REC: &[u8] = include_bytes!("../models/pp-ocrv6_small_rec.onnx");
static PP_OCRV6_DICT: &str = include_str!("../models/ppocrv6_dict.txt");
```

引擎由 `OAROCRBuilder::new(det, rec, "")` + `character_dict_content(DICT)` 构出来，模型源是
`oar-ocr` 的 `ModelSource::Memory`，所以既不开文件也不联网。两个配套约定：

- `Cargo.toml` 里 `oar-ocr` **不能**带 `auto-download` 特性——那个特性会按文件名从 ModelScope 拉模型，
  而且会让 `OAROCRBuilder::pp_ocrv6()` 把模型名当路径解析。
- 官方检测阈值（`score_threshold` 0.2 / `box_threshold` 0.45 / `unclip_ratio` 1.4 / `max_candidates` 3000）
  写在 `pp_ocrv6_small_detection()` 里：`OAROCRBuilder` 那个预设函数是 `pub(crate)`，拿不到，只能手抄。

代价是二进制变大：Small 一共约 31 MB（release 增量同量级）。换 Tiny 的步骤见 `models/NOTICE.md`。

内嵌这一步本身有测试兜底（`ext/nshsnap-native/src/lib.rs` 末尾的 `tests::embedded_models_run_offline`）：
它不碰网络也不读磁盘上的模型，只构造引擎跑一次推理。

```bash
cd ext/nshsnap-native && cargo test --offline --lib
```

## nsh.json 里的能力声明

声明了 `capabilities` 之后应用只能做列表里的事，所以这些都要在：

```json
"capabilities": {
  "application": true,
  "windows": true,
  "homeDir": true,
  "clipboard": true,
  "picker": true,
  "openUrl": true,
  "fs": { "read": ["${homeDir}"], "write": ["${homeDir}"] }
}
```

少 `application` 的话主窗口、菜单、退出都不会授予（日志会提示），少 `fs.write` 则保存 PNG 报
`filesystem write of ... is not granted`。

## 应用内更新

`nsh.json` 里声明了 GitHub Releases 作为更新源：

```json
"updater": { "github": "qq824045252-ship-it/snap" }
```

应用用 `nsh/updater` 完成检查、下载和替换自身（`src/update.ts` + `UpdatePanel.tsx`）：

- 启动 3 秒后静默检查一次（失败不打扰）；有新版时弹 toast 提示「可在设置里更新」。
- 「设置 → 应用更新」显示当前版本、手动「检查更新」、更新说明（`notes`），
  下载进度、以及「立即重启安装」（`installAndRestart`）/「退出时安装」（`installOnQuit`）。
- 托盘菜单也有「检查更新」，有新版时菜单项直接显示目标版本号。
- 装在不允许写入的位置或移动端（`canInstall === false`）时改为「前往下载页」（`openUrl(update.url)`）。
- 开发运行（`nsh run`/`nsh test`）里 `checkForUpdate` 返回 null，界面停留在「已是最新版本」。

更新清单的校验由 nsh 负责：只接受更新的版本、HTTPS、归档大小与 SHA-256 都核对；
如果以后配置 `updater.publicKey`，清单签名也会验证（`nsh keygen keys/update`，
私钥 `keys/update.secret` 别进仓库，发布时 `nsh update-manifest --key`）。
目前未配置 `publicKey`，走 GitHub Releases 的未签名清单。

### 发布流程

1. 改 `nsh.json` 的 `version`（semver，必须比上一版大）和 `build`。
2. 跑 `build.cmd`（Windows）：`nsh package` 会产出按发布命名的归档
   `nshsnap-<version>-windows-<arch>.zip`；随后脚本自动调用 `nsh update-manifest`，
   用 `--base-url https://github.com/qq824045252-ship-it/snap/releases/download/v<version>`
   生成 `latest.json`（根目录有 `CHANGES.md` 时自动作为更新说明写入）。
   产物都落在 `dist\\`（归档、`latest.json` 和交付副本）。
3. 在 GitHub 建标签 `v<version>` 的 Release（不能是 draft 或 prerelease），
   把 `dist\\nshsnap-<version>-windows-<arch>.zip` 和 `dist\\latest.json` 作为资产上传。
   App 读的是 `releases/latest/download/latest.json`，只提供更新的版本，旧清单不会降级。
4. 装过旧版的用户（≤ 0.3.2，没有内置更新检查）需要手动安装一次带更新能力的新版；
   从下一版起就能在应用内收到更新。

> 多点平台发布时，在每个平台各跑一次 `nsh package`（macOS 需 `--sign`），
> 用同一条 `nsh update-manifest` 把所有归档一起写进同一份 `latest.json`。

## 验证到哪一步

> Linux 构建前置（本次实测环境）：`nshsnap-native` 依赖的 `libspa-sys` 用 `bindgen` 生成绑定，
> 需要 `libclang` 和 clang 的资源目录头文件（`stdbool.h` 等）。本机已把 clang 23 解包在
> `~/.local/opt/clang/usr/`，并在 `~/.bashrc` 里导出：
> `LIBCLANG_PATH=~/.local/opt/clang/usr/lib`、
> `BINDGEN_EXTRA_CLANG_ARGS="-resource-dir=$HOME/.local/opt/clang/usr/lib/clang/23"`。
> 少了这两个变量 `nsh test` / `nsh build` 会在 `libspa-sys` 的 build script 报找不到 `libclang` 或 `stdbool.h`。

已验证（Windows，1280×840 窗口，`nsh check` 通过）：

- 窗口打开，图库两张示例图，选中即适应窗口（68%）。
- 保存 PNG 落盘成功：`~/Pictures/nshsnap/studio_desk_nshsnap_20261201-154927.png`，PNG 头合法、尺寸 1376×768 与原图一致。
- `nsh test`：26 个用例全过（15 个界面断言 + 11 个 Rust 测试；剪贴板写图的回归测试 `#[ignore]` 默认跳过，见下）。前提见上面「让 nsh 自己也用官方 cargo」。
- 托盘常驻（2026-12-02 实测）：点 `×` 后主窗口 `IsWindowVisible=false`、进程仍在；再启动第二次只起一个进程。
- 全局快捷键：`Alt+A` 被应用持有（`RegisterHotKey` 返回 `ERROR_HOTKEY_ALREADY_REGISTERED` 证明），
  隐身态按 `Alt+A` 能弹出 0,0–2560×1440 的全屏覆层，主窗口保持隐藏。
- 截图覆层（2026-12-02，2560×1440 / 150% DPI 实机）：拖出选区后工具条**贴着选区下方**出现、
  左边缘对齐、不压住选区；工具条里的标注工具在选区里画得出来（箭头 / 矩形 / 椭圆 / 画笔 / 序号 /
  文字 / 撤销 / 清空都点过），选区外不串色。
- 剪贴板（2026-12-02）：`ClipboardImage.write` 写入后，独立进程用 `EnumClipboardFormats` 看到
  `CF_DIBV5` / `CF_DIB` / `PNG`，`System.Windows.Forms.Clipboard.GetImage()` 能解出图像且像素正确；
  覆层里按 `Enter` 复制真实窗口（1488×1004）后，同一调用拿到同尺寸图像。Rust 侧另有一条
  `#[ignore]` 的回归测试 `clipboard_image::tests::writes_the_formats_windows_apps_paste_from`
  （`cargo test --offline --lib -- --ignored` 手动跑，会覆盖系统剪贴板）。
- 单实例与图标（`nsh package --target windows` 打出来的 `shsnap.exe`）：第二次启动 5 秒内自行退出、
  第一个实例的主窗口被唤出；exe / 任务栏图标是 `assets/icon.png` 那一版。
- 从系统打开与钉住（2026-12-03）：打包版第二次启动带 `pavilion_dusk.jpg` 的绝对路径，窗口切到该图并显示
  「已打开 1 张图片」；重复打开同一路径不新增副本，只选中原来那张；`nshsnap.pinnedImages.v1` 预置后重启，
  图片出现在图库顶部并标「已钉」。注册表里 `.png\OpenWithProgids` 只有 runner 的 ProgID，
  `RegisteredApplications` / `Capabilities\FileAssociations` / 右键菜单都已写入。

> [!NOTE]
> 更早的记录里有一条「整图 OCR 跑通，`ocrs` 返回结果」，那是旧实现（`ocrs` + `.rten`）的结论。
> OCR 已换成内嵌的 PP-OCRv6，那条不再适用，见下面的「未验证」。

未验证 / 已知欠缺：

- OCR 在真实窗口里：内嵌 PP-OCRv6 的引擎已验证到「离线跑出正确文字」——`cargo test --offline --lib`
  通过，把 `generated/chinese-ocr-test.png` 喂给同一套 `recognize_inner` 得到
  `中文OCR测试：你好，世界！` 与 `项目 Alpha 2026 验收` 两行，坐标合理；但还没在真实窗口里跑过
  整图 / 框选识别，`nsh run` 仍被文首那个宿主编译问题挡着。
- 覆层工具条的「翻到选区上方」分支、`框选 OCR` 按钮和 `保存` 按钮还没逐个实机点过：
  位置计算与合成逻辑和已跑通的复制共用一条路，OCR 与主窗口的「框选 OCR」共用
  `recognizeImageRegion`，保存与 `保存 PNG` 共用 `savePngDataUrl`。
- 主窗口「标注」页的切换、文字标注输入框还没在真实窗口里完整走过一遍。
- `nsh run --target web` 在本机不可用：wasm 目标需要 clang，本机没装。
- 真实双击取决于用户把 nshsnap 设为图片的默认程序（Windows 不允许程序静默修改）：注册和「设为默认看图」
  入口已就绪；系统「打开方式」/「默认应用」页里点「始终使用」这一步没能在前台会话里点过。

## 许可

应用代码用 MIT，见 [`LICENSE`](LICENSE)。

内嵌的 PP-OCRv6 模型与字表沿用 PaddleOCR 的 Apache License 2.0：分布式
（含二进制）请保留 [`ext/nshsnap-native/models/NOTICE.md`](ext/nshsnap-native/models/NOTICE.md)
与同目录的 [`LICENSE-APACHE-2.0.txt`](ext/nshsnap-native/models/LICENSE-APACHE-2.0.txt)。
