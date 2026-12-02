<!--
Tags: licences, third-party, notices, compliance
Model: glm-5.4 (ZCode)
Related: LICENSE, licenses/, public/ocr/models/NOTICE, public/fonts/OFL.txt, docs/ocr.md, tests/worker/licences.test.ts
-->

# Third-party notices

The MIT licence in [`LICENSE`](LICENSE) covers **this project's own code only**
(everything under `src/`, `migrations/`, `tests/`, `e2e/`, `scripts/`, `docs/`,
and the configuration files at the repository root), written by nuttea.

It does **not** cover the third-party material redistributed in this repository,
which remains under its upstream licence and is listed below with its full
licence text under [`licenses/`](licenses/):

- OCR model files and a derived TypeScript runtime — Apache-2.0
  ([`licenses/Apache-2.0.txt`](licenses/Apache-2.0.txt))
- ONNX Runtime Web binaries — MIT
  ([`licenses/ONNX-Runtime-MIT.txt`](licenses/ONNX-Runtime-MIT.txt)) plus its
  bundled third-party components
  ([`licenses/ONNX-Runtime-ThirdPartyNotices.txt`](licenses/ONNX-Runtime-ThirdPartyNotices.txt))
- IBM Plex fonts — SIL Open Font License 1.1 ([`public/fonts/OFL.txt`](public/fonts/OFL.txt))

npm dependencies (`package.json`) are not redistributed in this repository; each
carries its own licence in its published package.

All facts below were checked on 2026-12-01. Anything that could not be verified
is marked **Unverified**.

## 1. OCR model files — OpenThai2.0-OCR-Text

- **What:** text-line detector and recognizer (ONNX) plus the recognizer's
  character dictionary and the runtime's threshold configuration, used for the
  on-device OCR described in [`docs/ocr.md`](docs/ocr.md).
- **Upstream project:** iApp Technology,
  <https://huggingface.co/iapp/OpenThai2.0-OCR-Text> (the repository now also
  answers to newer names; its model card says "Earlier names (OpenThai2.0-OCR-Text …) redirect here").
- **Upstream licence:** Apache-2.0 — `license: apache-2.0` in the model card
  metadata and a "Licence: Apache-2.0" section in the model card, both read at
  revision `81237a7e44cee9588ca31bea0f0abdf0653adcb1` (branch `main`, last
  modified 2026-11-27). The repository publishes **no standalone LICENSE file**
  at that revision or at tag `v2.0.0`, although its README refers to one; the
  Apache-2.0 grant therefore rests on the model-card metadata and text.
- **Version:** the files are byte-identical to tag **`v2.0.0`**
  (commit `7a01019f901ce82f1890d171798d783b3d1ab00d`). The two `.onnx` files
  are unchanged at `main` (`v2.2.1`); `config.json` and `NOTICE` on `main` have
  grown since, and this repository carries the `v2.0.0` versions.
- **Derivation:** PP-OCRv6-tiny detector and recognizer, Copyright PaddlePaddle
  Authors, Apache-2.0 (<https://huggingface.co/PaddlePaddle>). `rec.onnx` is
  iApp's fine-tune of the PP-OCRv6-tiny recognizer with a Thai classifier. The
  upstream `NOTICE` is kept verbatim at
  [`public/ocr/models/NOTICE`](public/ocr/models/NOTICE).

| Local path | Upstream file | SHA-256 (git blob, LF) | Match to upstream |
|---|---|---|---|
| `public/ocr/models/det.onnx` | `det.onnx` | `193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8` | identical (equals the upstream LFS sha256) |
| `public/ocr/models/rec.onnx` | `rec.onnx` | `82ec89533346faadcb30df96703dad2dd7521de65709e60d83fd9745b8968124` | identical (equals the upstream LFS sha256) |
| `public/ocr/models/rec_dict.txt` | `rec_dict.txt` | `259ef2636cec0eeae225ae9fd9a63fa9305285650c22d7ec34fe8a82b24c2f1a` | identical content |
| `public/ocr/models/config.json` | `config.json` | `11599c0dae206381cb8ea11c1b7ce130b2e7971c19219f409785ee8c02ab5d94` | identical content |
| `public/ocr/models/NOTICE` | `NOTICE` | `4c0e4f27877836de51e29aec3918b6c743c3028cd4163b6661fd540336db32b3` | identical content |

**Modifications:** none to the content of any of these files. Two things to
know about the hashes:

- The SHA-256 values are of the file as stored in git (LF line endings). A
  Windows checkout with `core.autocrlf=true` rewrites the three text files
  (`rec_dict.txt`, `config.json`, `NOTICE`) to CRLF on disk, which changes
  their raw hash without changing their content;
  `tests/worker/licences.test.ts` accepts either form.
- Only four of these files are pinned by the test (`det.onnx`, `rec.onnx`,
  `rec_dict.txt`, `config.json`); `NOTICE` is listed here for completeness.

Replacing a model file therefore requires updating the hash in this table in
the same commit, or the test fails.

## 2. TypeScript OCR runtime — derived from the upstream Python runtime

The following modules are TypeScript ports of the upstream model's official
Python runtime (`runtime/line_engine.py`, `runtime/thai_norm.py` at
<https://huggingface.co/iapp/OpenThai2.0-OCR-Text>, tag `v2.0.0`). They are
**derived works under Apache-2.0** (Copyright iApp Technology and the
PP-OCRv6 authors as named in `NOTICE`), licensed under
[`licenses/Apache-2.0.txt`](licenses/Apache-2.0.txt), and are **not** covered by
this project's MIT licence. Each file's header comment names the ported
functions.

| Local path | Ported from upstream | What changed |
|---|---|---|
| `src/client/ocr/pipeline.ts` | `runtime/line_engine.py` (`LineOCR`) | rewritten from Python/NumPy/OpenCV to TypeScript over injected ONNX sessions and plain typed arrays |
| `src/client/ocr/detPost.ts` | `runtime/line_engine.py` (`detect`, `order_points`, `_mini_box`, `_box_score`, `_unclip`) | `pyclipper` replaced by exact rectangle expansion; contours reimplemented to match `cv2.findContours(RETR_LIST)` |
| `src/client/ocr/ctc.ts` | `runtime/line_engine.py` (`_ctc_detail`, `_words`, `_advance`) | CTC decoding and word boxes rewritten in TypeScript |
| `src/client/ocr/order.ts` | `runtime/line_engine.py` (`reading_order`, `_blocks`, `_gaps`, `_next_to`, `_prose`, `_numbered_across`, `_enum`, `page_skew`, `line_height`, `_fragments`, `_vertical`) | reading-order and grouping logic rewritten in TypeScript |
| `src/client/ocr/thaiText.ts` | `runtime/thai_norm.py` (`canonical`), `runtime/line_engine.py` (`fix_scripts`, `invalid_share`) | normalization tables and script fix-ups rewritten in TypeScript |
| `src/client/ocr/geom.ts` | the OpenCV/NumPy operations the upstream runtime uses | image and geometry primitives rewritten in TypeScript |

Not ports, but part of the same Apache-2.0-licensed engine and documented here
for completeness: `src/client/ocr/worker.ts`, `src/client/ocr/index.ts` and
`src/client/ocr/contract.ts` are this project's own code (MIT) that drives the
ported pipeline with ONNX Runtime Web. `src/client/ocr/progress.ts` is this
project's own code (MIT).

No file under `src/client/ocr-review/` names an upstream source; those modules
are this project's own code (MIT).

**Modifications (summary):** translated to TypeScript, with the algorithmic
changes listed above; the detector/recognition thresholds from the upstream
`det.yml` and `config.json` are folded into `DEFAULT_CONFIG` in
`pipeline.ts` (see `docs/ocr.md`, "Reference provenance"). The upstream Python
files themselves are **not** redistributed here.

## 3. ONNX Runtime Web — `public/ocr/ort/`

- **What:** the WebAssembly CPU backend and its JavaScript loader that run the
  OCR models inside the browser Web Worker.
- **Upstream project:** ONNX Runtime, Microsoft Corporation,
  <https://github.com/microsoft/onnxruntime> (npm package `onnxruntime-web`).
- **Upstream licence:** MIT — [`licenses/ONNX-Runtime-MIT.txt`](licenses/ONNX-Runtime-MIT.txt).
  The wasm binary also incorporates third-party components, whose notices are
  reproduced verbatim in
  [`licenses/ONNX-Runtime-ThirdPartyNotices.txt`](licenses/ONNX-Runtime-ThirdPartyNotices.txt).
- **Version:** `onnxruntime-web` **1.23.2** (`node_modules/onnxruntime-web/package.json`).
- **Origin of the copies:** both files were copied from
  `node_modules/onnxruntime-web/dist/` of that version.

| Local path | npm package file | SHA-256 (git blob, LF) | Byte-identical to the package? |
|---|---|---|---|
| `public/ocr/ort/ort-wasm-simd-threaded.wasm` | `dist/ort-wasm-simd-threaded.wasm` | `45eaee27761ad883742a8d4b8fce1538d60ce43b51adf1726fafccc59b8c1a15` | yes |
| `public/ocr/ort/ort-wasm-simd-threaded.mjs` | `dist/ort-wasm-simd-threaded.mjs` | `90a557d15c02bac4504d95b67f431d8594635ed2a0a62a7f2cd83d090ff91d3e` | yes, as committed |

**Modifications:** none to content. The `.mjs` file differs from the npm
package's file on a Windows working copy only by line endings (CRLF in the
checkout, LF in the package; 68 extra CR bytes). As committed to git it is
identical to the package file. The `.wasm` file is identical byte for byte.

Only the `wasm` (CPU, non-JSEP, non-asyncify) variant is redistributed; the
other backend files in the package are not shipped.

## 4. Fonts — `public/fonts/`

- **What:** the self-hosted web fonts: IBM Plex Sans Thai (weights 400, 500,
  600, 700) and IBM Plex Mono (weights 500, 600), each as a Thai-subset and a
  Latin-subset WOFF2 file:
  `plex-sans-thai-{400,500,600,700}-{thai,latin}.woff2` and
  `plex-mono-{500,600}-latin.woff2`.
- **Upstream project:** IBM Plex, IBM Corp.,
  <https://github.com/IBM/plex>.
- **Upstream licence:** SIL Open Font License, Version 1.1. The full licence
  text, with the copyright line `Copyright © 2017 IBM Corp. with Reserved Font
  Name "Plex"`, is kept at [`public/fonts/OFL.txt`](public/fonts/OFL.txt).
  **The Reserved Font Name rule applies:** "Plex" is a Reserved Font Name,
  so a modified version of the font software may not be distributed under the
  name "Plex" (OFL clause 3); the files here keep the upstream names and are
  redistributed as-is.
- **Version (from the fonts' own name tables):** IBM Plex Sans Thai 1.1
  (copyright 2019 IBM Corp.), IBM Plex Mono 2.3 (copyright 2017 IBM Corp.).
- **Modifications:** the files are small per-script subsets (for example 248
  and 134 glyphs per Sans Thai file), so they are subsetted builds rather
  than the full upstream font files. **Unverified:** which tool produced the
  subsets and from which exact upstream release; the subsetting was not done
  from a recorded source in this repository's history. The name tables still
  report "IBM Plex …", so under the OFL these are Modified Versions carrying a
  Reserved Font Name — the owner should confirm the origin of these subset
  files before relying on this section.

SHA-256 of the committed files:

| Local path | SHA-256 |
|---|---|
| `public/fonts/plex-sans-thai-400-thai.woff2` | `2d66381c26d32bf2a95bfe559d1a5ed5475fcdac3fa128e45a33301010d42056` |
| `public/fonts/plex-sans-thai-400-latin.woff2` | `82ddd36544e4776857cce6ab26d0e509d10c1eeddf872c1b16f421489b0096a7` |
| `public/fonts/plex-sans-thai-500-thai.woff2` | `7e01c133031aba4ca902d81930096f0224d83f808014c1232016b49e0a7ecff6` |
| `public/fonts/plex-sans-thai-500-latin.woff2` | `50cf74f017a2d3a07154e829a48d259c52cb4c068e80bed3b75a3dbe024d7168` |
| `public/fonts/plex-sans-thai-600-thai.woff2` | `ea935955dc3bccb684f8fb772dbd429250dd0d3dfee9483995a3ee3456471df8` |
| `public/fonts/plex-sans-thai-600-latin.woff2` | `2a1bc932c82cf188c06d8f29797dd31bc0604229571e08f340d816aa9e4014b4` |
| `public/fonts/plex-sans-thai-700-thai.woff2` | `0862e44c00761da16f929a078d2c6d5ed302b9eef84b143bc1c5a1c8a3a31878` |
| `public/fonts/plex-sans-thai-700-latin.woff2` | `ed45a51e88e4dac8cd8e0279327b96d3c899bb4c8a4acccd07f296c470284bba` |
| `public/fonts/plex-mono-500-latin.woff2` | `6e618344335cc436ffd25deba4f4cb5a60ca6c3a4832e67f236ca43922f74eea` |
| `public/fonts/plex-mono-600-latin.woff2` | `cecb8f0bc58b996a828bc0a23e2814e4acec33f0f531adf565c0248e242061e1` |

## 5. Icons — `public/icons/`

`public/icons/mark.svg`, `public/icons/mark-small.svg`,
`public/icons/mark-16.svg` (the vector marks, served to the header and the
source of everything below), and the PNGs rendered from them by
`scripts/build-icons.mjs`: `public/icons/favicon-16.png`,
`public/icons/favicon-32.png`, `public/icons/apple-touch-icon.png`,
`public/icons/icon-192.png`, `public/icons/icon-512.png`,
`public/icons/icon-maskable-512.png` (referenced by `index.html` and
`public/manifest.webmanifest`).

**Project artwork.** The mark — "the gap we fill together": a car whose
front panel has not arrived, and the owners, as dots, coming in to fill it —
was designed for this project on 2026-12-02. Concept graphics were generated
with OpenAI's gpt-image model (through the Codex CLI); one was chosen and
redrawn as vector geometry by the project owner, so the shipped files contain
no generated pixels. The car is a generic electric crossover; no vehicle
brand's badge or wordmark is reproduced. No third-party icon set is used. The
clock glyphs that these replaced (2026-11-29) were drawn by a one-off script.

## 6. Test fixture — `tests/fixtures/ocr/sample-shipping-table.jpg`

A 1080x326 screenshot of a Tesla parts-shipping table (Thai + English)
supplied by the project owner for the OCR test
(`tests/client/ocr.sample.test.ts`). SHA-256:
`5d45f779fffaf016c6cfd246e9e8fa5c1c85993dd22de717fac25d5f22673478`.
No third-party licence is claimed for it. The page it shows is a Tesla
interface; "Tesla" is a trademark of Tesla, Inc. and this project is not
affiliated with Tesla.

## 7. Licence texts shipped in this repository

| File | Source | SHA-256 of the local copy |
|---|---|---|
| `licenses/Apache-2.0.txt` | <https://www.apache.org/licenses/LICENSE-2.0.txt> (fetched 2026-12-01, verbatim) | `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30` |
| `licenses/ONNX-Runtime-MIT.txt` | `LICENSE` at tag `v1.23.2` of <https://github.com/microsoft/onnxruntime>, fetched via the jsDelivr GitHub mirror (fetched 2026-12-01, verbatim) | `2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c` |
| `licenses/ONNX-Runtime-ThirdPartyNotices.txt` | `ThirdPartyNotices.txt` at tag `v1.23.2` of the same repository, same route (fetched 2026-12-01, verbatim) | `e9e90971a8e75a9a8ac0c6412e29c1202d079998389915aa485f46c816c3b4cc` |
| `public/fonts/OFL.txt` | IBM Plex (shipped with the project) | unchanged in this change |

Notes on those fetches:

- The upstream ONNX Runtime file is named `LICENSE`, not `LICENSE.txt`;
  `LICENSE.txt` does not exist at `main` or at the tag, so the `v1.23.2` `LICENSE`
  file was used. `github.com` and `raw.githubusercontent.com` returned 404 for
  this repository from the fetching machine, so the file was retrieved from
  `cdn.jsdelivr.net/gh/microsoft/onnxruntime@v1.23.2/LICENSE`, which serves the
  raw Git file. **Unverified:** that the mirror's copy is byte-identical to
  GitHub's; its content is the standard MIT text with the Microsoft
  Corporation copyright line.
- `licenses/OpenThai2.0-OCR-Text-LICENSE` does not exist because the upstream
  model repository publishes no LICENSE file (see section 1); no text was
  invented to fill the gap.
