# Where these files came from

All seven files are PaddleOCR models (Apache-2.0, see `LICENSE` here), taken from the Sdcb.SimdPaddleOCR model packages on NuGet, version 1.0.1. None of them were changed. `tests/check.mjs` checks each file's size and SHA-256 against `tools/extract-text/engines.js`.

## Text recognition (one per language group)

The recognition models come from these NuGet packages, built from [sdcb/SimdPaddleOCR.Models](https://github.com/sdcb/SimdPaddleOCR.Models) at commit `1bc155bd89e910b540acdec1b48955559090a203`. Each package's `manifest.json` lists the official PaddlePaddle Hugging Face export it copies, with the revision and SHA-256. The hashes below match those exports.

| File | Package | Official export | Revision | Size | SHA-256 |
| --- | --- | --- | --- | --- | --- |
| `en_PP-OCRv5_mobile_rec.onnx` | Sdcb.SimdPaddleOCR.Models.EnglishV5 | [PaddlePaddle/en_PP-OCRv5_mobile_rec_onnx](https://huggingface.co/PaddlePaddle/en_PP-OCRv5_mobile_rec_onnx) | `3fafbc3b5dcf93dd72add9f48368be8a3a2cd33b` | 7848423 | `b5f833dfc5d0eb71da397b4efa06ebeee9b431b690a47d6af40d77d8eabc557f` |
| `te_PP-OCRv5_mobile_rec.onnx` | Sdcb.SimdPaddleOCR.Models.TeluguV5 | [PaddlePaddle/te_PP-OCRv5_mobile_rec_onnx](https://huggingface.co/PaddlePaddle/te_PP-OCRv5_mobile_rec_onnx) | `f1197c83430241c58c64b0952b3a80366d04eeba` | 7898759 | `8238bfc46d4cffe720ed6706e3842802467343497428693ff2bfb4e6b3caa36b` |
| `devanagari_PP-OCRv5_mobile_rec.onnx` | Sdcb.SimdPaddleOCR.Models.DevanagariV5 | [PaddlePaddle/devanagari_PP-OCRv5_mobile_rec_onnx](https://huggingface.co/PaddlePaddle/devanagari_PP-OCRv5_mobile_rec_onnx) | `251aec19e36739540d35e2cc943f6aa7503b98e5` | 7912311 | `cb789212ce96c69d3e74728ae4309d179281d68cb3945d0616b67cafab41c986` |

## Character lists

Each `.txt` file is the `dict.txt` from the same package as its model, renamed to match it. The recognition model's output classes are a blank, then these lines in order, then a space.

| File | Lines | SHA-256 |
| --- | --- | --- |
| `en_PP-OCRv5_mobile_rec.txt` | 436 | `e025a66d31f327ba0c232e03f407ae8d105e1e709e7ccb3f408aa778c24e70d6` |
| `te_PP-OCRv5_mobile_rec.txt` | 540 | `42f83f5d3fdb50778e4fa5b66c58d99a59ab7792151c5e74f34b8ffd7b61c9d6` |
| `devanagari_PP-OCRv5_mobile_rec.txt` | 568 | `09c7440bfc5477e5c41052304b6b185aff8c4a5e8b2b4c23c1c706f6fe1ee9fc` |

## Text detection

`PP-OCRv6_tiny_det.onnx` (1780590 bytes, SHA-256 `193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8`) is the embedded resource `Sdcb.SimdPaddleOCR.Models.ChineseV6Tiny.det.onnx` in the NuGet package Sdcb.SimdPaddleOCR.Models.ChineseV6Tiny 1.0.1, built from [sdcb/SimdPaddleOCR](https://github.com/sdcb/SimdPaddleOCR) at commit `709710b0fb5a14f3d4e24f8617056c0eb6b34bfd`. That package has no manifest, so unlike the recognition models it isn't confirmed to be byte for byte the same as a PaddlePaddle export. Detection only finds where lines of text are; it doesn't read them.

## Updating a model

Put the new file here, update its size and SHA-256 in `FILES` in `engines.js`, bump `CACHE_NAME` there so saved copies are fetched again, and update this file.
