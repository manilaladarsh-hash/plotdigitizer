import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/global.css';
import { App } from './App.tsx';
import { initWasmAsync } from './wasm/bridge.ts';

// Pre-warm compiled Rust/WASM engine on main thread (homography, curve fitting, image edits)
void initWasmAsync();

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root mount element #root was not found.');
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
