// React 18 Screens: Auth (Player + Admin), Ludo-Style Big Box Game Hub, and Mode Choice

import { html, useStore, useState, RawSvg } from './react-env.js';
import { APP_CONFIG } from '../config.js';
import { GAME_MODES } from '../utils/game-rules.js';
import { ICONS } from '../components/icons.js';
import {
  T,
  setScreen,
  setModal,
  setLanguage,
  selectGameMode,
  loginAction,
  signOutAction
} from './GameEngine.js';

function resizeAvatar(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = 128;
        c.height = 128;
        const ctx = c.getContext('2d');
        const min = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - min) / 2, (img.height - min) / 2, min, min, 0, 0, 128, 128);
        resolve(c.toDataURL('image/jpeg', 0.72));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

export function AuthScreen() {
  const s = useStore();
  const [adminTab, setAdminTab] = useState(false);
  const [name, setName] = useState(s.user?.name || '');
  const [email, setEmail] = useState(s.user?.email || '');
  const [password, setPassword] = useState('');
  const [adminPasscode, setAdminPasscode] = useState('');
  const [avatar, setAvatar] = useState(s.user?.avatar || '');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  const handleInstall = async () => {
    if (!s.deferredInstallPrompt) return;
    s.deferredInstallPrompt.prompt();
    await s.deferredInstallPrompt.userChoice;
    s.deferredInstallPrompt = null;
  };

  const handleLogin = async () => {
    if (!name.trim() || name.trim().length < 2) { setStatus('Enter your name (min 2 chars).'); return; }
    if (!email.trim() || !email.includes('@')) { setStatus('Enter a valid email address.'); return; }
    if (!password || password.length < 4) { setStatus('Password must be at least 4 characters.'); return; }
    if (adminTab && !adminPasscode.trim()) { setStatus('Enter Admin Passcode for Admin Access.'); return; }

    setBusy(true);
    setStatus('Entering the night...');
    try {
      await loginAction({
        name: name.trim(),
        email: email.trim(),
        password,
        avatar,
        adminPasscode: adminTab ? adminPasscode.trim() : ''
      });
      setStatus('');
    } catch (err) {
      setStatus(err?.message || 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  return html`
    <section className="screen start-bg active" id="authScreen">
      <div className="start-topbar">
        <div className="pill-tag">COTE 2.5D GPS</div>
        ${s.deferredInstallPrompt && html`<button className="install-pill show" type="button" onClick=${handleInstall}>Install</button>`}
        <div style=${{ display: 'flex', gap: '5px', alignItems: 'center' }}>
          <button className="icon-pill" type="button" onClick=${() => setModal('theme')} title="Customize Night Theme">
            <${RawSvg} svg=${ICONS.palette} />
          </button>
          <div className="lang-row">
            ${['en', 'hi', 'gu'].map((l) => html`
              <button key=${l} type="button" className=${`lang-btn ${s.lang === l ? 'active' : ''}`} onClick=${() => setLanguage(l)}>
                ${l === 'en' ? 'EN' : l === 'hi' ? 'हिं' : 'ગુજ'}
              </button>
            `)}
          </div>
        </div>
      </div>

      <div className="hero-stack">
        <div className="hero-inline-row">
          <label className="avatar-pill-btn" htmlFor="avatarInput" title="Upload Photo">
            ${avatar
              ? html`<img src=${avatar} alt="Avatar" />`
              : html`<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="8" r="3.5" stroke="currentColor" strokeWidth="2" style=${{ color: 'var(--volt)' }}/><path d="M5 19c0-3.3 3.1-5.5 7-5.5s7 2.2 7 5.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style=${{ color: 'var(--volt)' }}/></svg>`
            }
          </label>
          <label htmlFor="avatarInput" style=${{ fontSize: '0.74rem', color: 'var(--volt)', fontWeight: 800, cursor: 'pointer' }}>${T('uploadPhoto')}</label>
          <input id="avatarInput" type="file" accept="image/*" style=${{ display: 'none' }} onChange=${async (e) => {
            const file = e.target.files?.[0];
            if (file) setAvatar(await resizeAvatar(file));
          }} />
        </div>
        <h1 className="hero-headline">${APP_CONFIG.GAME_NAME}</h1>
        <p className="hero-sub">${T('authSub')}</p>
      </div>

      <div className="auth-glass">
        <div className="auth-tabs">
          <button type="button" id="tabPlayerLogin" className=${`auth-tab ${!adminTab ? 'active' : ''}`} onClick=${() => setAdminTab(false)}>Player Login</button>
          <button type="button" id="tabAdminLogin" className=${`auth-tab ${adminTab ? 'active' : ''}`} onClick=${() => setAdminTab(true)}>Admin Access</button>
        </div>
        <input className="inp" placeholder="Player Name" maxLength=${16} value=${name} onInput=${(e) => setName(e.target.value)} />
        <input className="inp" type="email" placeholder="Email" value=${email} onInput=${(e) => setEmail(e.target.value)} />
        <input className="inp" type="password" placeholder="Password (min 4 chars)" value=${password} onInput=${(e) => setPassword(e.target.value)} />
        ${adminTab && html`
          <input className="inp" type="password" placeholder="Admin Passcode" value=${adminPasscode} onInput=${(e) => setAdminPasscode(e.target.value)} />
        `}
        <div className="status-err">${status}</div>
        <button className="cta-volt" type="button" disabled=${busy} onClick=${handleLogin}>
          <span>${T('btnLogin')}</span>
          <span className="arrows">&gt;&gt;&gt;</span>
        </button>
        <p className="privacy-foot">${T('privacyNote')}</p>
      </div>
    </section>
  `;
}

export function HubScreen() {
  const s = useStore();
  return html`
    <section className="screen start-bg active" id="hubScreen">
      <div className="start-topbar">
        <div style=${{ display: 'flex', gap: '5px', alignItems: 'center' }}>
          <div className="pill-tag">${(s.user?.name || 'PLAYER').toUpperCase()}</div>
          ${s.user?.isAdmin && html`
            <button className="pill-tag admin" type="button" onClick=${() => setModal('admin')} style=${{ cursor: 'pointer' }}>
              <${RawSvg} svg=${ICONS.crown} /> ADMIN
            </button>
          `}
        </div>
        <div style=${{ display: 'flex', gap: '5px', alignItems: 'center' }}>
          <button className="icon-pill" type="button" onClick=${() => setModal('theme')} title="Night Theme & UI">
            <${RawSvg} svg=${ICONS.palette} />
          </button>
          <button className="icon-pill" type="button" onClick=${signOutAction}>${T('btnSignOut')}</button>
        </div>
      </div>

      <div className="hero-stack">
        <h1 className="hero-headline">SELECT NIGHT ARENA</h1>
        <p className="hero-sub">Pick a game card to play. Matches with 4+ players unlock The Mastermind role!</p>
      </div>

      <div className="hub-grid" id="hubGameGrid">
        <button className="game-box featured" type="button" onClick=${() => selectGameMode('classic')}>
          <div className="gb-top">
            <div className="gb-icon"><${RawSvg} svg=${ICONS.moon} /></div>
            <span className="gb-badge">GAME 1 · COTE GRID</span>
          </div>
          <div>
            <div className="gb-title">WILDERNESS IN THE DARK NIGHT</div>
            <div className="gb-sub">6×6 Tactical Grid, Designated Spots, Mastermind (4+), Vaults &amp; 30s Gate.</div>
          </div>
        </button>

        <button className="game-box coin-keep-box" type="button" onClick=${() => selectGameMode('coin_keep')}>
          <div className="gb-top">
            <div className="gb-icon"><${RawSvg} svg=${ICONS.shield} /></div>
            <span className="gb-badge">GAME 2 · STEAL LOOP</span>
          </div>
          <div>
            <div className="gb-title">COIN KEEP: STEAL LOOP</div>
            <div className="gb-sub">Steal Coins! Hold at end to win. 30s GPS Hide, Global Blackout &amp; 15m Loot.</div>
          </div>
        </button>

        <button className="game-box zone-box" type="button" onClick=${() => selectGameMode('zone_war')}>
          <div className="gb-top">
            <div className="gb-icon"><${RawSvg} svg=${ICONS.zone} /></div>
            <span className="gb-badge">ZONE WAR</span>
          </div>
          <div>
            <div className="gb-title">SECTOR ZERO: ZONES</div>
            <div className="gb-sub">4 rotating sectors: Safe, Coin Surge &amp; Storm Hazard!</div>
          </div>
        </button>

        <button className="game-box blitz-box" type="button" onClick=${() => selectGameMode('blitz')}>
          <div className="gb-top">
            <div className="gb-icon"><${RawSvg} svg=${ICONS.zap} /></div>
            <span className="gb-badge">20m SPRINT</span>
          </div>
          <div>
            <div className="gb-title">MIDNIGHT BLITZ</div>
            <div className="gb-sub">Tight 150m grid, rapid drops &amp; intense chases.</div>
          </div>
        </button>

        <button className="game-box drill-box" type="button" onClick=${() => selectGameMode('solo_drill')}>
          <div className="gb-icon"><${RawSvg} svg=${ICONS.radar} /></div>
          <div style=${{ flex: 1 }}>
            <div className="gb-title">SHADOW RADAR DRILL (SOLO / 1+)</div>
            <div className="gb-sub">Practice COTE Grid &amp; zones with a live roaming Bot Shade.</div>
          </div>
          <span className="gb-badge">PRACTICE</span>
        </button>
      </div>

      <button className="btn-ghost" type="button" onClick=${() => setScreen('joinScreen')}>
        Quick Join With Room Code
      </button>
    </section>
  `;
}

export function ChoiceScreen() {
  const s = useStore();
  const mode = GAME_MODES[s.selectedGameMode] || GAME_MODES.classic;

  return html`
    <section className="screen start-bg active" id="choiceScreen">
      <div className="start-topbar">
        <button className="icon-pill" type="button" onClick=${() => setScreen('hubScreen')}>${T('btnBack')}</button>
        <div className="pill-tag">${mode.badge}</div>
      </div>

      <div className="hero-stack">
        <h1 className="hero-headline">${mode.title}</h1>
        <p className="hero-sub">${mode.subtitle}</p>
      </div>

      <div style=${{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '14px' }}>
        <button className="choice-card primary" id="goCreateBtn" type="button" onClick=${() => setScreen('setupLobbyScreen')}>
          <h3>${T('btnCreateLobby')}</h3>
          <p>${T('createSub')}</p>
        </button>
        <button className="choice-card" id="goJoinBtn" type="button" onClick=${() => setScreen('joinScreen')}>
          <h3>${T('btnJoinLobby')}</h3>
          <p>${T('joinSub')}</p>
        </button>
      </div>
    </section>
  `;
}
