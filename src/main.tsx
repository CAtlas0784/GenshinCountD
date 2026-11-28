import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/jetbrains-mono';
import './styles/index.css';
import { DEPLOY } from './config';
import { initClockSync } from './lib/clockSync';
import { App } from './App';

void initClockSync(DEPLOY.vercelOrigin);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
