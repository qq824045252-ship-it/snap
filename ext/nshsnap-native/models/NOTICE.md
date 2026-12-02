# OCR 模型来源与许可

本目录的三个文件是 [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) 的 **PP-OCRv6 Small**
模型与其配套字表，经 [oar-ocr](https://github.com/greatv/oar-ocr) 的模型镜像分发。它们由
`src/lib.rs` 用 `include_bytes!` / `include_str!` 在**编译期**读入，因此：

- 构建产物里带着完整的模型，运行时不下载、不读磁盘上的模型文件；
- `Cargo.toml` 里 `oar-ocr` **没有**开 `auto-download` 特性，也就不存在隐式联网路径。

## 文件

| 文件 | 大小（字节） | SHA-256 |
| --- | --- | --- |
| `pp-ocrv6_small_det.onnx` | 9 880 512 | `d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e` |
| `pp-ocrv6_small_rec.onnx` | 21 159 378 | `5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634` |
| `ppocrv6_dict.txt` | 74 947 | `b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d` |

## 出处

- 上游模型：PaddleOCR 的 PP-OCRv6 Small（`pp-ocrv6_small_det` / `pp-ocrv6_small_rec` / `ppocrv6_dict`）。
- 分发镜像：ModelScope 仓库 `greatv/oar-ocr`（`oar-ocr-core` 的 `core/download/registry.rs` 里登记的
  文件名、大小与 SHA-256 就是上表的值）。
- 重新获取（需要联网，只需一次）：

  ```bash
  curl -L -o models/pp-ocrv6_small_det.onnx \
    "https://www.modelscope.cn/models/greatv/oar-ocr/resolve/master/pp-ocrv6_small_det.onnx"
  curl -L -o models/pp-ocrv6_small_rec.onnx \
    "https://www.modelscope.cn/models/greatv/oar-ocr/resolve/master/pp-ocrv6_small_rec.onnx"
  curl -L -o models/ppocrv6_dict.txt \
    "https://www.modelscope.cn/models/greatv/oar-ocr/resolve/master/ppocrv6_dict.txt"
  sha256sum models/*        # 与上表核对
  ```

  也可以用 `oar-ocr` 自带的缓存：开着 `auto-download` 跑一次识别，文件会落在 `$OAR_HOME`
  （默认 `~/.oar`）里，再拷进本目录。`~/.oar` 里额外存的 `.pp-ocrv6_small_det.onnx.sha256`
  之类的小文件是缓存的校验标记，不要一起拷进来。

## 许可

模型与字表沿用 PaddleOCR 的 **Apache License 2.0**。许可证全文见同目录
[`LICENSE-APACHE-2.0.txt`](./LICENSE-APACHE-2.0.txt)。分发本应用（含二进制）时请保留本文件与
该许可证副本。

## 换尺寸

`src/lib.rs` 里写死的是 Small（det 9.9 MB + rec 21.2 MB ≈ 31 MB 编进二进制）。若要换成 Tiny
（det 1.78 MB + rec 4.46 MB，字表 6 904 项而非 18 708 项），把上面三条 `curl` 中的文件名换成
`pp-ocrv6_tiny_det.onnx` / `pp-ocrv6_tiny_rec.onnx` / `ppocrv6_tiny_dict.txt`，并同步改
`lib.rs` 的三个 `include_*!` 路径；识别阈值也要改（Tiny 的 `box_threshold` 官方值是 **0.4**）。
