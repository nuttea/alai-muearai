/**
 * Licence and notice guards: this repository is public and redistributes
 * third-party assets, so the licence material must stay complete and true.
 * Fails when a licence text goes missing, when the notices stop naming a
 * redistributed asset, or when a bundled OCR asset is replaced without
 * updating its hash in THIRD_PARTY_NOTICES.md.
 *
 * Hashes in the notices are of the file as stored in git (LF line endings);
 * text files are normalised before hashing so a CRLF checkout still passes.
 *
 * Tags: tests, licences, third-party, compliance
 * Model: glm-5.4 (ZCode)
 * Related: LICENSE, THIRD_PARTY_NOTICES.md, licenses/, public/ocr/
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");
const read = (rel: string) => readFileSync(join(ROOT, rel));

/** Assets whose SHA-256 the notices must state, and which must match the file. */
const HASHED_ASSETS = [
  "public/ocr/models/det.onnx",
  "public/ocr/models/rec.onnx",
  "public/ocr/models/rec_dict.txt",
  "public/ocr/models/config.json",
  "public/ocr/models/NOTICE",
  "public/ocr/ort/ort-wasm-simd-threaded.wasm",
  "public/ocr/ort/ort-wasm-simd-threaded.mjs",
];
const TEXT_LIKE = /\.(txt|json|mjs)$|NOTICE$/;

/** Every asset path the notices must name. */
const NAMED_ASSETS = [
  ...HASHED_ASSETS,
  "public/fonts/OFL.txt",
  "public/icons/favicon-32.png",
  "tests/fixtures/ocr/sample-shipping-table.jpg",
];

describe("licence material", () => {
  it("ships the MIT licence for the project's own code", () => {
    const licence = read("LICENSE").toString("utf8");
    expect(licence).toMatch(/^MIT License/);
    expect(licence).toContain("Permission is hereby granted, free of charge");
    expect(licence).toContain("THE SOFTWARE IS PROVIDED \"AS IS\"");
  });

  it("ships the complete Apache-2.0 text", () => {
    const apache = read("licenses/Apache-2.0.txt").toString("utf8");
    expect(apache).toContain("Apache License");
    expect(apache).toContain("Version 2.0, January 2004");
    expect(apache).toContain("APPENDIX: How to apply the Apache License");
  });

  it("ships the ONNX Runtime MIT licence with Microsoft's copyright", () => {
    const mit = read("licenses/ONNX-Runtime-MIT.txt").toString("utf8");
    expect(mit).toContain("MIT License");
    expect(mit).toContain("Copyright (c) Microsoft Corporation");
    expect(mit).toContain("Permission is hereby granted, free of charge");
  });

  it("names every redistributed asset in the third-party notices", () => {
    const notices = read("THIRD_PARTY_NOTICES.md").toString("utf8");
    for (const asset of NAMED_ASSETS) expect(notices, asset).toContain(asset);
  });
});

describe("bundled OCR assets match the hashes in the notices", () => {
  const notices = read("THIRD_PARTY_NOTICES.md").toString("utf8");

  for (const asset of HASHED_ASSETS) {
    it(asset, () => {
      expect(existsSync(join(ROOT, asset)), `${asset} is missing`).toBe(true);
      let data = read(asset);
      if (TEXT_LIKE.test(asset)) data = Buffer.from(data.toString("utf8").replace(/\r\n/g, "\n"));
      const actual = createHash("sha256").update(data).digest("hex");
      // The notices list the hash on the same line as the path.
      const line = notices.split("\n").find((l) => l.includes(`\`${asset}\``) && /[0-9a-f]{64}/.test(l));
      expect(line, `no hash line for ${asset} in THIRD_PARTY_NOTICES.md`).toBeDefined();
      expect(line).toContain(actual);
    });
  }
});
