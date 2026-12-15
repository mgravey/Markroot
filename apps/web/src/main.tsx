import { sourceSerifUrl } from '@markroot/export';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { PaneErrorBoundary } from './components/PaneErrorBoundary.js';
import { registerServiceWorker } from './offline.js';
import '@fontsource/manrope/400.css';
import '@fontsource/manrope/600.css';
import '@fontsource/source-serif-4/400.css';
import '@fontsource/source-serif-4/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import './styles.css';

// The detached viewer mirrors document styles, including this shared PDF typeface.
const paperFont = document.createElement('style');
paperFont.textContent = `@font-face { font-family: 'Markroot Paper Serif'; src: url("${sourceSerifUrl}") format('truetype'); font-display: swap; }`;
document.head.append(paperFont);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PaneErrorBoundary label="Markroot">
      <App />
    </PaneErrorBoundary>
  </StrictMode>,
);

if (import.meta.env.PROD) void registerServiceWorker();
