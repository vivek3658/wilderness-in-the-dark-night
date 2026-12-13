// Single-Server Inbuilt React 18 Entrypoint
import { html, createRoot } from './ui/react-env.js';
import { App } from './ui/App.js';
import { bootApplication } from './ui/GameEngine.js';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(html`<${App} />`);
}

bootApplication();
