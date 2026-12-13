// Root Inbuilt React 18 App Shell with Clickable Tactical Icon Navigation Dock

import { html, useStore, RawSvg } from './react-env.js';
import { AuthScreen, HubScreen, ChoiceScreen } from './AuthAndHub.js';
import { SetupLobbyScreen, JoinScreen, LobbyScreen } from './LobbyFlows.js';
import { GameScreen } from './GameScreen.js';
import { GpsWatchdogBar, PopupStack, ThemeModal, AdminModal, InviteModal, QrScanModal } from './Modals.js';
import { ICONS } from '../components/icons.js';
import { setScreen, setModal } from './GameEngine.js';

function NavDock() {
  const s = useStore();
  if (!s.user || s.screen === 'authScreen' || s.screen === 'gameScreen') return null;

  const inLobby = s.screen === 'lobbyScreen';

  return html`
    <nav className="nav-dock" aria-label="Primary Navigation">
      <button
        type="button"
        className=${`nav-dock-btn ${s.screen === 'hubScreen' ? 'active' : ''}`}
        disabled=${inLobby}
        onClick=${() => setScreen('hubScreen')}
      >
        <${RawSvg} svg=${ICONS.home} />
        <span>Arenas</span>
      </button>
      <button
        type="button"
        className=${`nav-dock-btn ${s.screen === 'joinScreen' ? 'active' : ''}`}
        disabled=${inLobby}
        onClick=${() => setScreen('joinScreen')}
      >
        <${RawSvg} svg=${ICONS.qr} />
        <span>Join</span>
      </button>
      <button
        type="button"
        className=${`nav-dock-btn ${s.screen === 'setupLobbyScreen' ? 'active' : ''}`}
        disabled=${inLobby}
        onClick=${() => setScreen('setupLobbyScreen')}
      >
        <${RawSvg} svg=${ICONS.sliders} />
        <span>Rules</span>
      </button>
      <button
        type="button"
        className=${`nav-dock-btn ${s.activeModal === 'theme' ? 'active' : ''}`}
        onClick=${() => setModal(s.user?.isAdmin && s.activeModal !== 'admin' ? 'admin' : 'theme')}
      >
        <${RawSvg} svg=${s.user?.isAdmin ? ICONS.crown : ICONS.palette} />
        <span>${s.user?.isAdmin ? 'Admin' : 'Theme'}</span>
      </button>
    </nav>
  `;
}

export function App() {
  const s = useStore();

  let screenView = null;
  if (s.screen === 'authScreen') screenView = html`<${AuthScreen} />`;
  else if (s.screen === 'hubScreen') screenView = html`<${HubScreen} />`;
  else if (s.screen === 'choiceScreen') screenView = html`<${ChoiceScreen} />`;
  else if (s.screen === 'setupLobbyScreen') screenView = html`<${SetupLobbyScreen} />`;
  else if (s.screen === 'joinScreen') screenView = html`<${JoinScreen} />`;
  else if (s.screen === 'lobbyScreen') screenView = html`<${LobbyScreen} />`;
  else if (s.screen === 'gameScreen') screenView = html`<${GameScreen} />`;

  return html`
    <div className="app-shell" id="appShell">
      <${GpsWatchdogBar} />
      <${PopupStack} />
      ${screenView}
      <${NavDock} />
      <${ThemeModal} />
      <${AdminModal} />
      <${InviteModal} />
      <${QrScanModal} />
    </div>
  `;
}
