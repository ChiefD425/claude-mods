---
name: litedoc
description: Use whenever a PDF comes up (user attaches, names, downloads or links one, or a task needs to read one). Convert it to Markdown once with litedoc-cli and read the .md from then on, because the .md costs far fewer tokens than the PDF.
---

# litedoc: PDF to Markdown, once

Standing rule: never read a PDF directly more than once. Convert it, then reference the `.md`.
Source: https://github.com/0xovo/LiteDoc (MIT, `litedoc-cli` 3.5.0, installed via pip, uses Playwright's Chromium).
Measured: a 60-page, 17.5 MB benefits guide became a 100 KB `.md`.

## Setup (once per machine)

```bash
pip install litedoc-cli
playwright install chromium   # skip if Playwright's Chromium is already installed
litedoc --version
```

## Steps

1. Look for `<name>.md` beside the PDF. If it exists and is newer than the PDF, read that and stop.
2. Otherwise convert:
   ```bash
   litedoc convert "<path>.pdf" -o "<pdf-dir>/"
   ```
   The `.md` lands next to the PDF with the same base name. Check the exit status and read the head of the `.md` before trusting it.
3. Read the `.md` (with `offset`/`limit` or `ctx_execute_file` for large ones), never the PDF.
4. Tell the user where the `.md` is, so later turns and sessions reuse it.

## Options

| Need | Flag |
|---|---|
| Only some pages | Split the PDF first (for example with `pypdf`), then convert the slice. `--pages` wrote an empty file in litedoc-cli 3.5.0. A partial `.md` is not a cache hit for the full file, so name it `<name>.p1-5.md` |
| Scanned, image-only or broken-font pages | `--ocr`. Without it an image-only deck converts to almost nothing. With it, 19 slides took about 160 s |
| Figures and charts | `--images "<dir>/images"` |
| Layout, coordinates, tables as rows | `--json` |
| Many PDFs | `litedoc convert a.pdf b.pdf -o out/` |

## Where it fails

Image-only PDFs convert to almost nothing without `--ocr`. Side-by-side blocks (invoice headers) and multi-column infographic pages interleave, scanned math and tables are rough (Tesseract), and designed layouts (posters, magazines) come out messy. When the `.md` looks wrong for the pages that matter, read those pages from the PDF with the `pdf` skill instead and say so. Pages litedoc flags as low confidence are marked in the output.

## Not for

Filling forms, signing or annotating (use the `pdf-viewer` skills), and PDFs where exact visual layout is the point.
