import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { requestPersistentStorage } from './db/initStorage';
import { initPwaUpdater } from './services/pwaUpdater';
import './index.css';

// Invoke persistent storage request and timer-safe PWA SW updater at application bootstrap
void requestPersistentStorage();
initPwaUpdater();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
