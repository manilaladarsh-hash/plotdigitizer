import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { initWasmSyncFromBytes } from '../src/wasm/bridge.ts';

const wasmPath = resolve(
  process.cwd(),
  'src/wasm/pkg/plotdigitizer_core_bg.wasm',
);
const wasmBytes = readFileSync(wasmPath);
const ok = initWasmSyncFromBytes(wasmBytes);
if (!ok) {
  throw new Error(`Failed to initialize Rust WASM core from ${wasmPath}`);
}
