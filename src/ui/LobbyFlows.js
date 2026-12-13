// React 18 Screens: Pre-Lobby Settings Setup, Camera-Free CAPS Join, Active Lobby + Squad Chat

import { html, useStore, useState, useRef, useEffect, RawSvg } from './react-env.js';
import { isValidRoomCode, normalizeRoomCode, validateLobbyStart } from '../utils/game-rules.js';
import { formatAccuracyBadge } from '../services/gps.js';
import { ICONS } from '../components/icons.js';
import { buildInviteUrl, copyTextSafely, decodeQrFromImageFile } from '../components/qrModal.js';
import {
  T,
  myMatchId,
  setScreen,
  setModal,
  updateSettings,
  setExamPreference,
  toggleLobbyReady,
  createLobbyAndEnter,
  joinLobbyRoom,
  calibrateNearHost,
  sendLobbyChat,
  startMatchByHost,
  leaveCurrentRoom
} from './GameEngine.js';

export function SetupLobbyScreen() {
  const s = useStore();
  const cfg = s.settings;
  const isCoinKeep = cfg.gameMode === 'coin_keep';
  const isY3V3 = cfg.gameMode === 'cote_y3v3';
  const durPresets = isY3V3 ? [10, 15, 20, 30] : [10, 20, 30, 45, 60];
  const maxDur = isY3V3 ? 30 : 120;

  return html`
    <section className="screen active" id="setupLobbyScreen">
      <div className="lobby-wrap">
        <div className="start-topbar">
          <button className="icon-pill" type="button" onClick=${() => setScreen('choiceScreen')}>${T('btnBack')}</button>
          <div className="pill-tag">${isCoinKeep ? 'COIN KEEP SETUP' : 'PRE-LOBBY SETUP'}</div>
        </div>

        <div className="hero-stack" style=${{ margin: '2px 0' }}>
          <h2 style=${{ fontSize: '1.3rem', fontWeight: 900 }}>${T('setupTitle')}</h2>
          <p className="hero-sub">${T('setupSub')}</p>
        </div>

        <div className="card">
          <div className="field-label">Squad / Exam Title</div>
          <input className="inp" maxLength=${26} value=${cfg.matchName} onInput=${(e) => updateSettings({ matchName: e.target.value })} placeholder="Special Exam: Island" />
        </div>

        <div className="card">
          <div className="field-label">Arena Terrain &amp; Grid Radius</div>
          <div className="chip-grid">
            <button type="button" className=${`chip ${cfg.terrain === 'ground' ? 'on' : ''}`} onClick=${() => updateSettings({ terrain: 'ground' })}>Open Ground</button>
            <button type="button" className=${`chip ${cfg.terrain === 'chali' ? 'on' : ''}`} onClick=${() => updateSettings({ terrain: 'chali' })}>Street / Chali</button>
          </div>
          <div className="chip-grid">
            ${[150, 220, 250, 350, 500].map((r) => html`
              <button key=${r} type="button" className=${`chip ${cfg.arenaRadiusM === r ? 'on' : ''}`} onClick=${() => updateSettings({ arenaRadiusM: r })}>
                ${r}m
              </button>
            `)}
          </div>
        </div>

        <div className="card">
          <div className="field-label"><span>Min / Max Players &amp; Duration</span><span>Min ${cfg.minPlayers} · ${cfg.durationMins}m</span></div>
          <div className="chip-grid">
            ${[2, 3, 4, 6, 8].map((mp) => html`
              <button key=${mp} type="button" className=${`chip ${cfg.minPlayers === mp ? 'on' : ''}`} disabled=${cfg.gameMode === 'solo_drill'} onClick=${() => updateSettings({ minPlayers: mp })}>
                Min ${mp}
              </button>
            `)}
          </div>
          <div className="chip-grid">
            ${durPresets.map((m) => html`
              <button key=${m} type="button" className=${`chip ${cfg.durationMins === m ? 'on' : ''}`} onClick=${() => updateSettings({ durationMins: m })}>
                ${m}m
              </button>
            `)}
          </div>
          <div className="chat-input-row">
            <input className="inp" type="number" min=${3} max=${maxDur} value=${cfg.durationMins} onInput=${(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v) && v >= 3 && v <= maxDur) updateSettings({ durationMins: Math.round(v) });
            }} placeholder=${`Custom minutes (3-${maxDur})`} />
            <div className="chip-grid">
              ${[[20, '20'], [50, '50'], [100, '100']].map(([cap, lbl]) => html`
                <button key=${cap} type="button" className=${`chip ${cfg.maxCap === cap ? 'on' : ''}`} onClick=${() => updateSettings({ maxCap: cap })}>
                  Max ${lbl}
                </button>
              `)}
            </div>
          </div>
        </div>

        <div className="card">
          <div className="field-label">Zone Settings (Large-Game Complexity)</div>
          <div className="chip-grid" id="setupZoneChips">
            <button type="button" className=${`chip ${!cfg.zoneComplexity ? 'on' : ''}`} onClick=${() => updateSettings({ zoneComplexity: false })}>Classic Grid</button>
            <button type="button" className=${`chip ${cfg.zoneComplexity ? 'on' : ''}`} onClick=${() => updateSettings({ zoneComplexity: true })}>Zone Tactical (4 Sectors + Storm)</button>
          </div>
          ${cfg.zoneComplexity && html`
            <div className="chip-grid">
              ${[60, 90, 120].map((sec) => html`
                <button key=${sec} type="button" className=${`chip ${cfg.zoneShiftSec === sec ? 'on' : ''}`} onClick=${() => updateSettings({ zoneShiftSec: sec })}>
                  Shift Every ${sec}s
                </button>
              `)}
            </div>
          `}
        </div>

        ${isCoinKeep && html`
          <div className="card" style=${{ borderColor: 'rgba(245,158,11,0.45)' }}>
            <div className="field-label">
              <span>Coin Keep (No Vaults · Hold Last Wins)</span>
              <span>${cfg.coinCount === 'auto' ? 'Auto 1:5 Ratio ★' : `${cfg.coinCount} Coin(s)`}</span>
            </div>
            <div className="chip-grid">
              <button type="button" className=${`chip ${cfg.coinCount === 'auto' ? 'on' : ''}`} onClick=${() => updateSettings({ coinCount: 'auto' })}>
                Auto Ratio (10p = 2 ★)
              </button>
              ${[1, 2, 3, 5].map((cnt) => html`
                <button key=${cnt} type="button" className=${`chip ${cfg.coinCount === cnt ? 'on' : ''}`} onClick=${() => updateSettings({ coinCount: cnt })}>
                  ${cnt} Coin${cnt > 1 ? 's' : ''}
                </button>
              `)}
            </div>
            <div className="field-label" style=${{ marginTop: '4px' }}>Personal GPS Hide (30s) — Start / Max Cap</div>
            <div className="chip-grid">
              ${[1, 2, 3].map((st) => html`
                <button key=${st} type="button" className=${`chip ${cfg.startSelfHideUses === st ? 'on' : ''}`} onClick=${() => updateSettings({ startSelfHideUses: st })}>
                  Start: ${st}
                </button>
              `)}
              ${[2, 3, 5].map((mx) => html`
                <button key=${mx} type="button" className=${`chip ${cfg.maxSelfHideUses === mx ? 'on' : ''}`} onClick=${() => updateSettings({ maxSelfHideUses: mx })}>
                  Max: ${mx}
                </button>
              `)}
            </div>
            <div className="field-label" style=${{ marginTop: '4px' }}>Cooldown &amp; Random Loot Drop Timer</div>
            <div className="chip-grid">
              ${[30, 45, 60].map((cd) => html`
                <button key=${cd} type="button" className=${`chip ${cfg.selfHideCooldownSec === cd ? 'on' : ''}`} onClick=${() => updateSettings({ selfHideCooldownSec: cd })}>
                  CD: ${cd}s
                </button>
              `)}
              ${[2, 5, 10, 15].map((lm) => html`
                <button key=${lm} type="button" className=${`chip ${cfg.lootIntervalMins === lm ? 'on' : ''}`} onClick=${() => updateSettings({ lootIntervalMins: lm })}>
                  Loot: ${lm}m
                </button>
              `)}
            </div>
          </div>
        `}

        <div className="card">
          <div className="field-label">Capture / Kill &amp; GPS Precision</div>
          ${!isCoinKeep && html`
            <div className="chip-grid">
              <button type="button" className=${`chip ${cfg.captureRule === 'eliminate' ? 'on' : ''}`} onClick=${() => updateSettings({ captureRule: 'eliminate' })}>Capture / Kill (Eliminate)</button>
              <button type="button" className=${`chip ${cfg.captureRule === 'convert' ? 'on' : ''}`} onClick=${() => updateSettings({ captureRule: 'convert' })}>Capture (Convert to Shade)</button>
            </div>
          `}
          <div className="chip-grid">
            <button type="button" className=${`chip ${cfg.gpsMode === 'precise' ? 'on' : ''}`} onClick=${() => updateSettings({ gpsMode: 'precise' })}>Strict Phone GPS</button>
            <button type="button" className=${`chip ${cfg.gpsMode === 'tolerant' ? 'on' : ''}`} onClick=${() => updateSettings({ gpsMode: 'tolerant' })}>Mixed Laptop + Phone</button>
          </div>
          <div className="chip-grid">
            <button type="button" className=${`chip ${cfg.allowSkipTimer ? 'on' : ''}`} onClick=${() => updateSettings({ allowSkipTimer: true })}>Allow Skip 30s Timer</button>
            <button type="button" className=${`chip ${!cfg.allowSkipTimer ? 'on' : ''}`} onClick=${() => updateSettings({ allowSkipTimer: false })}>Lock 30s Timer</button>
          </div>
        </div>

        <button className="cta-volt" id="confirmCreateLobbyBtn" type="button" onClick=${createLobbyAndEnter}>
          <span>${T('btnCreateRoomNow')}</span>
        </button>
      </div>
    </section>
  `;
}

export function JoinScreen() {
  const s = useStore();
  const [rawCode, setRawCode] = useState('');
  const [status, setStatus] = useState('');

  const normalized = normalizeRoomCode(rawCode);
  const valid = isValidRoomCode(normalized);

  const handleInput = (e) => {
    const val = e.target.value;
    setRawCode(val.includes('http') ? val : normalizeRoomCode(val));
    setStatus('');
  };

  const handlePaste = async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) setRawCode(normalizeRoomCode(txt));
    } catch {
      setStatus('Clipboard access blocked — paste directly in the box.');
    }
  };

  const handleJoin = () => {
    if (!valid) {
      setStatus('Invalid format! Use PREFIX-CODE (e.g. NIGHT-404A or ZONE-123B).');
      return;
    }
    s.isHost = false;
    joinLobbyRoom(normalized);
  };

  return html`
    <section className="screen start-bg active" id="joinScreen">
      <div className="start-topbar">
        <button className="icon-pill" type="button" onClick=${() => setScreen('choiceScreen')}>${T('btnBack')}</button>
        <div className="pill-tag">JOIN ROOM</div>
      </div>

      <div className="auth-glass" style=${{ marginTop: 'auto', marginBottom: 'auto' }}>
        <div className="field-label"><span>Room Code (Auto-CAPS)</span><span>e.g. NIGHT-404A</span></div>
        <div className="invite-row">
          <input
            id="joinCodeInput"
            className=${`invite-code-box ${valid ? 'valid' : rawCode.length > 0 ? 'invalid' : ''}`}
            placeholder="NIGHT-404A"
            maxLength=${120}
            autoCapitalize="characters"
            spellCheck=${false}
            value=${rawCode}
            onInput=${handleInput}
          />
          <button className="chip on" id="pasteCodeBtn" type="button" onClick=${handlePaste}>
            <${RawSvg} svg=${ICONS.paste} /> Paste
          </button>
        </div>
        <div className="privacy-foot" style=${{ textAlign: 'left' }}>
          Format: PREFIX-CODE (3–6 letters, hyphen, 3–5 chars) or paste invite link.
        </div>
        <div className="status-err">${status}</div>
        <button className="cta-volt" type="button" onClick=${handleJoin}>
          <span>${T('btnJoinRoom')}</span>
          <span className="arrows">&gt;&gt;&gt;</span>
        </button>

        <div style=${{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '7px', marginTop: '4px' }}>
          <label className="btn-ghost" htmlFor="qrImageInput" style=${{ cursor: 'pointer' }}>Upload QR Image</label>
          <input id="qrImageInput" type="file" accept="image/*" style=${{ display: 'none' }} onChange=${(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            decodeQrFromImageFile(file, (rc) => { s.isHost = false; joinLobbyRoom(rc); }, (err) => setStatus(err));
            e.target.value = '';
          }} />
          <button className="btn-ghost" id="openQrScanBtn" type="button" onClick=${() => setModal('qrScan')}>Camera Scan</button>
        </div>
      </div>
    </section>
  `;
}

export function LobbyScreen() {
  const s = useStore();
  const [chatText, setChatText] = useState('');
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState('');
  const feedRef = useRef(null);

  useEffect(() => {
    if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
  }, [s.lobbyChat.length]);

  const acc = s.myGps.accuracy;
  const myId = myMatchId();
  const hostEntry = s.roster.find((p) => p.isHost && p.id !== myId && p.clientId !== s.clientId);
  const cfg = s.settings;
  const isY3V3 = cfg.gameMode === 'cote_y3v3';

  let gpsBannerCls = 'gps-banner';
  let gpsBannerTxt = 'Acquiring GPS lock... Keep Location ON (15s watchdog active).';
  if (s.myGps.calibrated) {
    gpsBannerCls = 'gps-banner ok';
    gpsBannerTxt = 'Location calibrated near Host arena (±2m offset).';
  } else if (acc <= 25) {
    gpsBannerCls = 'gps-banner ok';
    gpsBannerTxt = `High-precision GPS locked (±${Math.round(acc)}m).`;
  } else if (acc < 900) {
    gpsBannerTxt = `Coarse Wi-Fi/Laptop GPS (±${Math.round(acc)}m). Move outdoors or Snap to Host.`;
  }

  return html`
    <section className="screen active" id="lobbyScreen">
      <div className="lobby-wrap">
        <div className="start-topbar">
          <div style=${{ display: 'flex', gap: '5px', alignItems: 'center' }}>
            <div className="pill-tag">${s.isHost ? 'HOST' : 'PLAYER'}</div>
            <div className="pill-tag">${cfg.matchName.toUpperCase()}</div>
          </div>
          <button className="icon-pill danger" type="button" onClick=${() => leaveCurrentRoom('manual')}>${T('btnLeaveLobby')}</button>
        </div>

        <div className="card">
          <div className="field-label">${T('lobInvite')}</div>
          <div className="invite-row">
            <div className="invite-code-box">${s.roomCode}</div>
            <button className="chip on" id="shareInviteBtn" type="button" onClick=${() => setModal('invite')}>${T('btnShareInvite')}</button>
            <button className="chip" type="button" onClick=${async () => {
              await copyTextSafely(buildInviteUrl(s.roomCode));
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            }}>${copied ? 'Copied!' : T('btnCopy')}</button>
          </div>
        </div>

        <div className="card">
          <div className="field-label">
            <span>${T('lblTerrain')}</span>
            <span>${isY3V3 ? (s.roster.length >= 6 ? 'Commander Unlocked!' : '6+ unlocks Commander') : cfg.gameMode === 'coin_keep' ? (cfg.coinCount === 'auto' ? `${Math.max(1, Math.floor(s.roster.length / 5))} Coin(s) · 1:5 Ratio` : `${cfg.coinCount} Coin Winner(s)`) : (s.roster.length >= 4 ? 'Mastermind Unlocked!' : '4+ unlocks Mastermind')}</span>
          </div>
          <div className="settings-summary">
            <span className="summary-pill">Mode: <strong>${cfg.gameMode === 'coin_keep' ? 'Coin Keep' : cfg.gameMode.toUpperCase()}</strong></span>
            <span className="summary-pill">Terrain: <strong>${cfg.terrain === 'chali' ? 'Street/Chali' : 'Open Ground'}</strong></span>
            <span className="summary-pill">Grid: <strong>6×6 COTE (${cfg.arenaRadiusM}m)</strong></span>
            <span className="summary-pill">Time: <strong>${cfg.durationMins}m</strong></span>
            <span className="summary-pill">Zones: <strong>${cfg.zoneComplexity ? `4 Sectors (${cfg.zoneShiftSec}s)` : 'Classic'}</strong></span>
            ${cfg.gameMode === 'coin_keep'
              ? html`
                  <span className="summary-pill">Coins: <strong>${cfg.coinCount === 'auto' ? `Auto (${Math.max(1, Math.floor(s.roster.length / 5))}/${s.roster.length})` : cfg.coinCount}</strong></span>
                  <span className="summary-pill">Rule: <strong>No Vaults · Hold Last Wins</strong></span>
                  <span className="summary-pill">GPS Hide: <strong>${cfg.startSelfHideUses}/${cfg.maxSelfHideUses} (${cfg.selfHideCooldownSec}s CD)</strong></span>
                  <span className="summary-pill">Loot: <strong>Every ${cfg.lootIntervalMins}m</strong></span>
                `
              : html`<span className="summary-pill">Rule: <strong>${cfg.captureRule === 'convert' ? 'Convert' : 'Eliminate'}</strong></span>`
            }
          </div>
          <div className=${gpsBannerCls}>
            <span>${gpsBannerTxt}</span>
            ${!s.myGps.calibrated && acc > 25 && !s.isHost && hostEntry?.pos && html`
              <button className="chip" type="button" onClick=${calibrateNearHost} style=${{ padding: '4px 9px' }}>Snap Near Host</button>
            `}
          </div>
        </div>

        ${isY3V3 && html`
          <div className="card" style=${{ borderColor: 'rgba(139,92,246,0.45)' }}>
            <div className="field-label">
              <span>COTE Y3V3 Squad &amp; Role Election</span>
              <span>Team &amp; VIP/Guard Pick</span>
            </div>
            <div className="chip-grid">
              ${[['AUTO', 'Auto Balance'], ['A', 'Class A'], ['B', 'Class B']].map(([teamVal, lbl]) => html`
                <button key=${teamVal} type="button" className=${`chip ${s.preferredTeam === teamVal ? 'on' : ''}`} onClick=${() => setExamPreference({ team: teamVal })}>
                  ${lbl}
                </button>
              `)}
            </div>
            <div className="chip-grid">
              ${[
                ['AUTO', 'Auto Role'],
                ['vip', '★ VIP Leader'],
                ['guard', '🛡️ Bodyguard'],
                ['commander', '📡 Commander (6+)'],
                ['agent', '🎯 Field Agent']
              ].map(([roleVal, lbl]) => html`
                <button key=${roleVal} type="button" className=${`chip ${s.preferredExamRole === roleVal ? 'on' : ''}`} onClick=${() => setExamPreference({ role: roleVal })}>
                  ${lbl}
                </button>
              `)}
            </div>
          </div>
        `}

        <div className="card">
          <div className="field-label"><span>${T('lblRoster')}</span><span>${s.roster.length}/${cfg.maxCap}</span></div>
          <div className="roster-grid">
            ${s.roster.map((p) => {
              const badge = formatAccuracyBadge(p.accuracy, p.calibrated);
              const examTag = isY3V3
                ? ` · ${p.preferredTeam && p.preferredTeam !== 'AUTO' ? `Class ${p.preferredTeam}` : 'Auto'}${p.preferredExamRole && p.preferredExamRole !== 'AUTO' ? ` (${p.preferredExamRole.toUpperCase()})` : ''}`
                : '';
              return html`
                <div key=${p.clientId || p.id} className="roster-card">
                  ${p.avatar ? html`<img src=${p.avatar} alt=${p.name} />` : html`<div className="roster-fallback">${(p.name || 'P')[0].toUpperCase()}</div>`}
                  <div className="roster-info">
                    <div className="roster-name">${p.name}${p.isHost ? ' ★' : ''}${p.isAdmin ? ' 👑' : ''}${p.isReady ? ' ✅' : ''}</div>
                    <div className="roster-gps">${badge.text}${examTag}</div>
                  </div>
                </div>
              `;
            })}
          </div>
        </div>

        <div className="card chat-card">
          <div className="field-label">${T('lblChat')}</div>
          <div className="chat-feed" id="lobbyChatFeed" ref=${feedRef}>
            ${!s.lobbyChat.length
              ? html`<div className="chat-empty">No messages yet. Coordinate before starting!</div>`
              : s.lobbyChat.map((m) => html`
                  <div key=${m.id} className=${`chat-msg ${m.senderId === myId ? 'me' : ''}`}>
                    <div className="chat-meta">${m.senderId === myId ? 'You' : m.senderName}</div>
                    <div className="chat-bubble">${m.text}</div>
                  </div>
                `)
            }
          </div>
          <div className="chat-quick-row">
            ${['Ready!', 'Wait 30s', 'GPS locked', 'Start match!'].map((q) => html`
              <button key=${q} type="button" className="chat-quick-btn" onClick=${() => sendLobbyChat(q)}>${q}</button>
            `)}
          </div>
          <div className="chat-input-row">
            <input className="inp" placeholder="Message squad..." maxLength=${160} value=${chatText} onInput=${(e) => setChatText(e.target.value)} onKeyDown=${(e) => {
              if (e.key === 'Enter') { sendLobbyChat(chatText); setChatText(''); }
            }} />
            <button className="chat-send-btn" type="button" onClick=${() => { sendLobbyChat(chatText); setChatText(''); }}>Send</button>
          </div>
        </div>

        <div className="status-err" style=${{ textAlign: 'center' }}>${err}</div>

        ${(() => {
          const check = validateLobbyStart(s.roster, cfg);
          return s.isHost
            ? html`
                <button className="cta-volt" type="button" disabled=${!check.ok} style=${!check.ok ? { opacity: 0.45, cursor: 'not-allowed' } : {}} onClick=${() => startMatchByHost(setErr)}>
                  <span>${check.ok ? T('btnStartMatch') : `NEED MIN ${cfg.gameMode === 'solo_drill' ? 1 : cfg.minPlayers} PLAYERS (${s.roster.length}/${cfg.minPlayers})`}</span>
                </button>
              `
            : html`
                <div style=${{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                  <button type="button" className=${s.isReady ? 'cta-volt' : 'btn-ghost'} onClick=${toggleLobbyReady}>
                    ${s.isReady ? 'READY ✓' : 'TAP READY'}
                  </button>
                  <div className="waiting-box">${T('waitingHost')}</div>
                </div>
              `;
        })()}
      </div>
    </section>
  `;
}
