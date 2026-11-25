# 第三方组件与许可

本项目自身代码以 [PolyForm Noncommercial 1.0.0](LICENSE) 许可发布（**禁止商业使用**）。以下第三方组件随扩展一起分发，遵循各自许可。

## PDF.js (pdfjs-dist)

- 版本：4.10.38
- 位置：`vendor/pdfjs/`
- 许可：Apache License 2.0
- 版权：Copyright 2024 Mozilla Foundation
- 完整许可文本：`vendor/pdfjs/LICENSE`
- 项目主页：https://github.com/mozilla/pdf.js

分发时保留的组件包括：

| 文件/目录 | 用途 |
|---|---|
| `vendor/pdfjs/build/pdf.mjs` | PDF 解析与渲染 API |
| `vendor/pdfjs/build/pdf.worker.mjs` | PDF.js worker |
| `vendor/pdfjs/web/pdf_viewer.mjs` | 官方 viewer 组件（PDFViewer / TextLayerBuilder 等） |
| `vendor/pdfjs/web/pdf_viewer.css` + `web/images/` | viewer 样式与图标 |
| `vendor/pdfjs/standard_fonts/` | PDF 标准字体（Foxit / Liberation） |
| `vendor/pdfjs/cmaps/` | CJK 字符映射表 |

这些文件均未修改（原样复制），仅通过 `src/pdf/pdf-viewer.js` 以本地 URL 加载。
若后续升级 pdfjs-dist，请同步更新本表中的版本号与 `vendor/pdfjs/LICENSE`。

## 图标

`icons/` 下的图标为本项目自制（Python Pillow 生成），随项目以同一许可（PolyForm Noncommercial 1.0.0）发布。
