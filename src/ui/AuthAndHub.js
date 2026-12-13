// React 18 Screens: Auth (Player + Admin), Tactical 4-Game Hub, and Mode Choice (Unslopped UI)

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
    if (!name.trim() || name.trim().length < 2) { setStatus('Name must be at least 2 characters.'); return; }
    if (!email.trim() || !email.includes('@')) { setStatus('Enter a valid email address.'); return; }
    if (!password || password.length < 4) { setStatus('Password must be at least 4 characters.'); return; }
    if (adminTab && !adminPasscode.trim()) { setStatus('Admin Passcode is required.'); return; }

    setBusy(true);
    setStatus('Authenticating...');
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
        <div className="pill-tag">TACTICAL GPS</div>
        ${s.deferredInstallPrompt && html`<button className="install-pill show" type="button" onClick=${handleInstall}>Install</button>`}
        <div style=${{ display: 'flex', gap: '5px', alignItems: 'center' }}>
          <button className="icon-pill" type="button" onClick=${() => setModal('theme')} title="Theme">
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
              : html`<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="8" r="3.5" stroke="currentColor" strokeWidth="2" style=${{ color: 'var(--volt)' }}/><path d="M5 19c0-3.3 3.1-5.5 7-5.5s7 2.2 7 5.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style=${{ color: 'var(--volt)' }}/></svg>`
            }
          </label>
          <label htmlFor="avatarInput" style=${{ fontSize: '0.73rem', color: 'var(--volt)', fontWeight: 700, cursor: 'pointer' }}>${T('uploadPhoto')}</label>
          <input id="avatarInput" type="file" accept="image/*" style=${{ display: 'none' }} onChange=${async (e) => {
            const file = e.target.files?.[0];
            if (file) setAvatar(await resizeAvatar(file));
          }} />
        </div>
        <h1 className="hero-headline">${APP_CONFIG.GAME_NAME}</h1>
        <p className="hero-sub">Real-time 2.5D GPS tactical operations suite.</p>
      </div>

      <div className="auth-glass">
        <div className="auth-tabs">
          <button type="button" id="tabPlayerLogin" className=${`auth-tab ${!adminTab ? 'active' : ''}`} onClick=${() => setAdminTab(false)}>Player</button>
          <button type="button" id="tabAdminLogin" className=${`auth-tab ${adminTab ? 'active' : ''}`} onClick=${() => setAdminTab(true)}>Admin Access</button>
        </div>
        <input className="inp" placeholder="Callsign / Name" maxLength=${16} value=${name} onInput=${(e) => setName(e.target.value)} />
        <input className="inp" type="email" placeholder="Email" value=${email} onInput=${(e) => setEmail(e.target.value)} />
        <input className="inp" type="password" placeholder="Password (min 4 chars)" value=${password} onInput=${(e) => setPassword(e.target.value)} />
        ${adminTab && html`
          <input className="inp" type="password" placeholder="Admin Passcode" value=${adminPasscode} onInput=${(e) => setAdminPasscode(e.target.value)} />
        `}
        <div className="status-err">${status}</div>
        <button className="cta-volt" type="button" disabled=${busy} onClick=${handleLogin}>
          <span>${T('btnLogin')}</span>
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
          <button className="icon-pill" type="button" onClick=${() => setModal('theme')} title="Theme">
            <${RawSvg} svg=${ICONS.palette} />
          </button>
          <button className="icon-pill" type="button" onClick=${signOutAction} title="Sign Out">
            <${RawSvg} svg=${ICONS.exit} />
          </button>
        </div>
      </div>

      <div className="hero-stack">
        <h1 className="hero-headline">OPERATIONS HUB</h1>
        <p className="hero-sub">Select an arena mode. Matches with 4+ players unlock The Mastermind.</p>
      </div>

      <div className="hub-grid" id="hubGameGrid">
        <button className="game-box" type="button" onClick=${() => selectGameMode('classic')}>
          <div className="gb-top">
            <div className="gb-icon"><${RawSvg} svg=${ICONS.moon} /></div>
            <span className="gb-badge">GAME 1</span>
          </div>
          <div>
            <div className="gb-title">WILDERNESS NIGHT</div>
            <div className="gb-sub">6×6 Grid, Vaults, Mastermind &amp; 30s Gate.</div>
          </div>
        </button>

        <button className="game-box coin-keep-box" type="button" onClick=${() => selectGameMode('coin_keep')}>
          <div className="gb-top">
            <div className="gb-icon"><${RawSvg} svg=${ICONS.shield} /></div>
            <span className="gb-badge">GAME 2</span>
          </div>
          <div>
            <div className="gb-title">COIN KEEP</div>
            <div className="gb-sub">Steal Loop, 30s GPS Hide &amp; 15m Loot.</div>
          </div>
        </button>

        <button className="game-box zone-box" type="button" onClick=${() => selectGameMode('cote_y3v3')}>
          <div className="gb-top">
            <div className="gb-icon"><${RawSvg} svg=${ICONS.users} /></div>
            <span className="gb-badge">GAME 3</span>
          </div>
          <div>
            <div className="gb-title">EXAM Y3V3 TEAMS</div>
            <div className="gb-sub">Class A vs B, VIP Leaders &amp; Spot Capture.</div>
          </div>
        </button>

        <button className="game-box blitz-box" type="button" onClick=${() => selectGameMode('pubg_royale')}>
          <div className="gb-top">
            <div className="gb-icon"><${RawSvg} svg=${ICONS.crosshair} /></div>
            <span className="gb-badge">GAME 4</span>
          </div>
          <div>
            <div className="gb-title">NIGHTZONE ROYALE</div>
            <div className="gb-sub">Real-time ballistic aim &amp; shrinking zone.</div>
          </div>
        </button>

        <button className="game-box drill-box" type="button" onClick=${() => selectGameMode('solo_drill')}>
          <div className="gb-icon"><${RawSvg} svg=${ICONS.radar} /></div>
          <div style=${{ flex: 1 }}>
            <div className="gb-title">RECON DRILL (SOLO TEST)</div>
            <div className="gb-sub">Calibration &amp; Bot Shade simulation.</div>
          </div>
          <span className="gb-badge">1+</span>
        </button>
      </div>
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

      <div style=${{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '12px' }}>
        <button className="choice-card primary" id="goCreateBtn" type="button" onClick=${() => setScreen('setupLobbyScreen')}>
          <h3>${T('btnCreateLobby')}</h3>
          <p>Configure min players, fixed radius, zones &amp; mode rules before inviting.</p>
        </button>
        <button className="choice-card" id="goJoinBtn" type="button" onClick=${() => setScreen('joinScreen')}>
          <h3>${T('btnJoinLobby')}</h3>
          <p>Enter CAPS invite code, paste link, or upload QR screenshot.</p>
        </button>
      </div>
    </section>
  `;
}
