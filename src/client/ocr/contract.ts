/**
 * Browser OCR public contract — the ONLY surface the UI should import.
 *
 * Tags: ocr, thai, contract
 * Model: iapp/OpenThai2.0-OCR-Text (HF, Apache-2.0) via ONNX Runtime Web (wasm, CPU)
 * Related: docs/ocr.md, src/client/ocr/pipeline.ts, src/client/ocr/worker.ts
 *
 * Privacy: everything runs locally in the page's Worker. Image pixels are never
 * sent to any server — recognition fetches only static model files from this app's
 * own origin.
 */

/** 4 corners in ORIGINAL image pixel coordinates, ordered TL, TR, BR, BL. */
export type OcrBox = [number, number][];

export interface OcrWord {
  text: string;
  /** 0..1 mean character probability of the token. */
  confidence: number;
  box: OcrBox;
}

export interface OcrLine {
  /** Canonicalized Thai/Latin text (NFC, sara am composed, look-alikes fixed). */
  text: string;
  /** 0..1 mean character probability. */
  confidence: number;
  /** Reading-order row (rows top to bottom; lines within a row left to right). */
  row: number;
  /** Line quad in original image coordinates. */
  box: OcrBox;
  /** Space-separated tokens with sub-boxes (present for normal horizontal lines). */
  words?: OcrWord[];
}

export interface OcrPageResult {
  /** "empty" = no text line survived the filters (handwriting/scene photo likely). */
  status: 'ok' | 'empty';
  /** Full text in reading order; rows joined with "\n". */
  text: string;
  /** 0..1 char-count-weighted mean line confidence (0 when empty). */
  confidence: number;
  lines: OcrLine[];
  /** Dimensions of the analyzed image in pixels. */
  width: number;
  height: number;
  /** Page turn auto-applied by orientation correction. */
  rotation: 0 | 90 | 180 | 270;
  /** Wall-clock milliseconds for the whole run. */
  ms: number;
}

export type OcrProgress =
  | { stage: 'models'; loaded: number; total: number }
  | { stage: 'working' }
  | { stage: 'ready' };

export interface OcrRecognizeOptions {
  onProgress?: (p: OcrProgress) => void;
}

export interface OcrEngine {
  /** Idempotent: loads wasm + models and warms both sessions. Call early (e.g. on mount). */
  ensureReady(onProgress?: (p: OcrProgress) => void): Promise<void>;
  /**
   * Recognize one image fully locally. Pass the file Blob directly — do not
   * upload, downscale or canvas-convert it first. Calls are serialized.
   */
  recognize(image: ImageBitmap | Blob, opts?: OcrRecognizeOptions): Promise<OcrPageResult>;
  /** Terminates the worker. The engine is unusable afterwards. */
  dispose(): void;
}
