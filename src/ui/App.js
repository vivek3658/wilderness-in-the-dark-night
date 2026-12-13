// Root Inbuilt React 18 App Shell

import { html, useStore } from './react-env.js';
import { AuthScreen, HubScreen, ChoiceScreen } from './AuthAndHub.js';
import { SetupLobbyScreen, JoinScreen, LobbyScreen } from './LobbyFlows.js';
import { GameScreen } from './GameScreen.js';
import { GpsWatchdogBar, PopupStack, ThemeModal, AdminModal, InviteModal, QrScanModal } from './Modals.js';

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
      <div className="dynamic-island"></div>
      <${GpsWatchdogBar} />
      <${PopupStack} />
      ${screenView}
      <${ThemeModal} />
      <${AdminModal} />
      <${InviteModal} />
      <${QrScanModal} />
    </div>
  `;
}
