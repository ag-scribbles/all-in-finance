// Where the text reader keeps its parts on a computer. The phone version brings its own (phone/ocr-files.ts).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const part = (name: string): Uint8Array => readFileSync(createRequire(import.meta.url).resolve(name));
export const ocrProgram = async (): Promise<Uint8Array> => part('tesseract.js-core/tesseract-core-simd-lstm.wasm');
export const ocrLetters = async (): Promise<Uint8Array> => part('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz');
