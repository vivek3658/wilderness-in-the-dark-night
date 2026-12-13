// React 18 Screen: 2.5D Classroom of the Elite Grid Map + Mastermind Interactive Deck + HUD + Modals

import { html, useStore, useState, useRef, useEffect, RawSvg } from './react-env.js';
import { APP_CONFIG } from '../config.js';
import { haversineM } from '../utils/geo.js';
import { findNearestCaptureTarget, findNearestStealTarget } from '../utils/game-rules.js';
import { findNearestCoinHolder } from '../utils/coin-keep.js';
import { WEAPONS } from '../utils/ballistics.js';
import { getPlayerZone } from '../utils/zones.js';
import { getGridCellForPos } from '../utils/grid.js';
import { formatAccuracyBadge } from '../services/gps.js';
import { ICONS } from '../components/icons.js';
import {
  T,
  myMatchId,
  mapEngine,
  renderMap,
  getNearestTarget,
  selectNavTarget,
  toggleCountdownMinimized,
  handleMapClick,
  performGameAction,
  setManualAimHeading,
  toggleDeviceCompassAim,
  skipCountdownTimer,
  sendGameChat,
  leaveCurrentRoom,
  setModal,
  drawCertToCanvas,
  mastermindDeployDecoy,
  mastermindTriggerScan,
  mastermindTriggerJam
} from './GameEngine.js';
import { notifyStore } from '../state/store.js';

export function GameScreen() {
  const s = useStore();
  const mapContainerRef = useRef(null);
  const chatFeedRef = useRef(null);
  const certCanvasRef = useRef(null);
  const [chatText, setChatText] = useState('');

  useEffect(() => {
    if (mapContainerRef.current && s.center) {
      mapEngine.init({
        containerEl: mapContainerRef.current,
        center: s.center,
        is3D: s.is3D,
        radiusM: s.settings.arenaRadiusM,
        onUserDrag: () => { s.followGps = false; notifyStore(); },
        onMapClick: handleMapClick,
        onObjectiveClick: selectNavTarget
      });
      renderMap();
    }
  }, [s.matchId]);

  useEffect(() => {
    if (chatFeedRef.current && s.chatOpen) {
      chatFeedRef.current.scrollTop = chatFeedRef.current.scrollHeight;
    }
  }, [s.gameChat.length, s.chatOpen]);

  useEffect(() => {
    if (s.activeModal === 'cert' && certCanvasRef.current) {
      drawCertToCanvas(certCanvasRef.current);
    }
  }, [s.activeModal, s.certInfo]);

  const myId = myMatchId();
  const me = s.players.find((p) => p.id === myId);
  const isCoinKeep = s.settings.gameMode === 'coin_keep';
  const isY3V3 = s.settings.gameMode === 'cote_y3v3';
  const isPubg = s.settings.gameMode === 'pubg_royale';
  const myVip = isY3V3 && me ? s.players.find((p) => p.team === me.team && p.isVip && p.role !== 'captured') : null;
  const commanderVipDist = isY3V3 && me?.role === 'commander' && myVip ? Math.round(haversineM(me.pos, myVip.pos)) : null;
  const isOw = me?.role === 'overwatch';
  const isShade = me?.role === 'shade';
  const isMastermind = me?.role === 'mastermind';
  const now = Date.now();
  const globalShutdown = now < s.globalShutdownUntilTs;
  const selfHiddenNow = me && (me.gpsHiddenUntil || 0) > now;
  const hiddenDark = (!isOw && !isShade && !s.lightOn && !isCoinKeep && !isPubg) || globalShutdown;
  const jammed = now < s.jamUntilTs;

  const myCell = s.grid && me ? getGridCellForPos(me.pos, s.grid) : null;
  const myZone = s.zones.length && me ? getPlayerZone(me.pos, s.zones) : null;
  const outOfBounds = me ? haversineM(s.center, me.pos) > (s.settings.arenaRadiusM || 220) : false;

  const mm = String(Math.floor(s.secLeft / 60)).padStart(2, '0');
  const ss = String(s.secLeft % 60).padStart(2, '0');
  const isFinal20 = s.secLeft <= s.totalSec * APP_CONFIG.FINAL_HOPE_PCT;
  const accInfo = formatAccuracyBadge(s.myGps.accuracy, s.myGps.calibrated);

  const activeClockSec = isCoinKeep ? s.nextLootSec : s.nextCoinSec;
  const cm = Math.floor(activeClockSec / 60);
  const cs = String(activeClockSec % 60).padStart(2, '0');
  const nearest = (!jammed && !globalShutdown && me) ? getNearestTarget(me) : null;

  const shades = s.players.filter((p) => p.role === 'shade');
  let shadeDist = 999;
  if (me) for (const sh of shades) shadeDist = Math.min(shadeDist, haversineM(me.pos, sh.pos));

  const coinHolders = isCoinKeep ? s.players.filter((p) => p.hasCoin) : [];

  // Action tile configs
  let tiles = [
    { ico: s.lightOn ? '🔦' : '🌑', lbl: s.lightOn ? T('lightOn') : T('hideMode'), sub: s.lightOn ? 'Tap to Hide' : 'Invisible', variant: s.lightOn ? 'volt' : '', disabled: false },
    { ico: html`<${RawSvg} svg=${ICONS.zap} />`, lbl: T('steal'), sub: 'Near ≤12m', variant: '', disabled: true },
    { ico: html`<${RawSvg} svg=${ICONS.shield} />`, lbl: T('deposit'), sub: 'Go to Vault', variant: '', disabled: true }
  ];

  if (me && isPubg) {
    const weapon = WEAPONS[me.weaponId || 'carbine'] || WEAPONS.carbine;
    const onShotCd = now - s.lastShotAt < weapon.cooldownMs;
    tiles = [
      {
        ico: html`<${RawSvg} svg=${ICONS.crosshair} />`,
        lbl: (me.ammo || 0) > 0 ? `FIRE (${me.ammo})` : 'RELOAD',
        sub: `${weapon.name} · ${weapon.rangeM}m`,
        variant: 'crimson',
        disabled: onShotCd
      },
      {
        ico: html`<${RawSvg} svg=${ICONS.radar} />`,
        lbl: s.sonarCd > 0 ? `${s.sonarCd}s` : 'SCAN',
        sub: '4s thermal sweep',
        variant: '',
        disabled: s.sonarCd > 0
      },
      {
        ico: html`<${RawSvg} svg=${ICONS.medkit} />`,
        lbl: (me.medkits || 0) > 0 && (me.hp ?? 100) < 100 ? `HEAL (${me.medkits})` : 'RELOAD',
        sub: `HP ${me.hp ?? 100} · ARM ${me.armor ?? 0}`,
        variant: (me.medkits || 0) > 0 && (me.hp ?? 100) < 100 ? 'volt' : '',
        disabled: false
      }
    ];
  } else if (me && isY3V3) {
    const nearEnemy = s.players.find((p) => p.id !== me.id && p.team !== me.team && p.role !== 'captured' && haversineM(me.pos, p.pos) <= 16);
    tiles = [
      {
        ico: html`<${RawSvg} svg=${ICONS.eye} />`,
        lbl: s.lightOn ? 'VISIBLE' : 'STEALTH',
        sub: 'Toggle beacon',
        variant: s.lightOn ? 'volt' : '',
        disabled: false
      },
      {
        ico: html`<${RawSvg} svg=${ICONS.target} />`,
        lbl: 'TAG RIVAL',
        sub: nearEnemy ? `${nearEnemy.name} (${nearEnemy.isVip ? 'VIP +100' : '+30'})` : 'Get ≤16m',
        variant: nearEnemy ? 'crimson' : '',
        disabled: !nearEnemy
      },
      me.role === 'commander'
        ? {
            ico: html`<${RawSvg} svg=${ICONS.radar} />`,
            lbl: 'ORDER VIP',
            sub: commanderVipDist !== null ? `VIP ${commanderVipDist}m · Tap` : 'Send Squad Order',
            variant: 'volt',
            disabled: false
          }
        : {
            ico: html`<${RawSvg} svg=${ICONS.radar} />`,
            lbl: s.sonarCd > 0 ? `${s.sonarCd}s` : 'TEAM SCAN',
            sub: '5s enemy reveal',
            variant: '',
            disabled: s.sonarCd > 0
          }
    ];
  } else if (me && isCoinKeep) {
    const usesLeft = me.selfHideUsesLeft || 0;
    const cdLeftSec = Math.max(0, Math.ceil(((me.selfHideCooldownUntil || 0) - now) / 1000));
    const hideDisabled = usesLeft <= 0 || cdLeftSec > 0;
    const boost = now < s.stealBoostUntilTs ? 10 : 0;
    const stealRad = APP_CONFIG.STEAL_RADIUS_M + boost + (s.settings.gpsMode === 'tolerant' ? 8 : 2);
    const holderTarget = findNearestCoinHolder(me, s.players, stealRad);
    const canStealCoin = !me.hasCoin && Boolean(holderTarget) && !s.tamperFlag;

    let lootTile = { ico: '📦', lbl: 'Loot Slot', sub: `Next ${cm}:${cs}`, variant: '', disabled: true };
    if ((me.globalShutdownCharges || 0) > 0) {
      lootTile = { ico: '📡', lbl: `Global Off (${me.globalShutdownCharges})`, sub: '30s Blackout', variant: 'crimson', disabled: false };
    } else if ((me.radarRevealCharges || 0) > 0) {
      lootTile = { ico: '👁️', lbl: `Reveal (${me.radarRevealCharges})`, sub: '12s Scan', variant: 'volt', disabled: false };
    } else if ((me.stealBoostCharges || 0) > 0) {
      lootTile = { ico: '⚡', lbl: `Boost (${me.stealBoostCharges})`, sub: '+10m Steal', variant: 'volt', disabled: false };
    }

    tiles = [
      {
        ico: selfHiddenNow ? '🌑' : '🕶️',
        lbl: selfHiddenNow ? 'GPS Hidden' : `GPS Hide (${usesLeft}/${s.settings.maxSelfHideUses})`,
        sub: selfHiddenNow ? '30s Stealth' : cdLeftSec > 0 ? `CD ${cdLeftSec}s` : '30s Hide',
        variant: selfHiddenNow ? 'volt' : '',
        disabled: hideDisabled
      },
      {
        ico: html`<${RawSvg} svg=${ICONS.zap} />`,
        lbl: me.hasCoin ? 'Holding 🪙' : 'Steal Coin',
        sub: me.hasCoin ? 'Evade rivals!' : canStealCoin ? `${holderTarget.player.name} (${Math.round(holderTarget.dist)}m)` : `Get ≤${stealRad}m`,
        variant: canStealCoin ? 'crimson' : me.hasCoin ? 'volt' : '',
        disabled: !canStealCoin
      },
      lootTile
    ];
  } else if (me) {
    if (isOw) {
      tiles = [
        { ico: html`<${RawSvg} svg=${ICONS.gps} />`, lbl: 'Ping Map', sub: 'Tap 2.5D grid', variant: 'volt', disabled: false },
        { ico: '⚠️', lbl: 'Warn Shade', sub: 'Alert allies', variant: 'crimson', disabled: false },
        { ico: '🪙', lbl: 'Call Coin', sub: 'Guide Runners', variant: '', disabled: false }
      ];
    } else if (isShade) {
      const cap = findNearestCaptureTarget(me, s.players, APP_CONFIG.CAPTURE_RADIUS_M, s.settings.gpsMode);
      tiles = [
        { ico: '💀', lbl: T('capture'), sub: cap ? `${cap.player.name} (${Math.round(cap.dist)}m)` : 'Get ≤15m', variant: cap ? 'crimson' : '', disabled: !cap },
        { ico: html`<${RawSvg} svg=${ICONS.radar} />`, lbl: s.sonarCd > 0 ? `${s.sonarCd}s` : T('sonar'), sub: '2.5D pulse scan', variant: '', disabled: s.sonarCd > 0 },
        { ico: '👁️', lbl: 'Stealth Rule', sub: 'Coins blink 4s', variant: '', disabled: false }
      ];
    } else if (isMastermind) {
      const nearVault = s.vaults.find((v) => haversineM(me.pos, v.pos) <= APP_CONFIG.VAULT_RADIUS_M);
      const canDeposit = me.pocket > 0 && Boolean(nearVault) && !s.tamperFlag;
      tiles = [
        { ico: s.lightOn ? '🔦' : '🌑', lbl: s.lightOn ? T('lightOn') : T('hideMode'), sub: 'Stealth Cover', variant: s.lightOn ? 'volt' : '', disabled: false },
        { ico: html`<${RawSvg} svg=${ICONS.crown} />`, lbl: 'Puppeteer', sub: 'Grid Deck', variant: 'volt', disabled: false },
        canDeposit
          ? { ico: html`<${RawSvg} svg=${ICONS.shield} />`, lbl: T('deposit'), sub: `Vault ${nearVault.id}`, variant: 'volt', disabled: false }
          : { ico: '👁️', lbl: s.scanCd > 0 ? `${s.scanCd}s` : 'Intel Scan', sub: 'Reveal Grid', variant: '', disabled: s.scanCd > 0 }
      ];
    } else {
      const nearVault = s.vaults.find((v) => haversineM(me.pos, v.pos) <= APP_CONFIG.VAULT_RADIUS_M);
      const steal = findNearestStealTarget(me, s.players, APP_CONFIG.STEAL_RADIUS_M, s.settings.gpsMode);
      const canSteal = Boolean(steal) && !s.tamperFlag;
      const canDeposit = me.pocket > 0 && Boolean(nearVault) && !s.tamperFlag;
      tiles = [
        { ico: s.lightOn ? '🔦' : '🌑', lbl: s.lightOn ? T('lightOn') : T('hideMode'), sub: s.lightOn ? 'Tap to Hide' : 'Invisible', variant: s.lightOn ? 'volt' : '', disabled: false },
        { ico: html`<${RawSvg} svg=${ICONS.zap} />`, lbl: T('steal'), sub: canSteal ? `${steal.player.name} (${Math.round(steal.dist)}m)` : 'Near ≤12m', variant: canSteal ? 'crimson' : '', disabled: !canSteal },
        { ico: html`<${RawSvg} svg=${ICONS.shield} />`, lbl: T('deposit'), sub: canDeposit ? `Vault ${nearVault.id}` : 'Go to Vault', variant: canDeposit ? 'volt' : '', disabled: !canDeposit }
      ];
    }
  }

  return html`
    <section className="screen active" id="gameScreen">
      <div className="game-layout">
        <div className="map-viewport">
          <div id="map" ref=${mapContainerRef} className="map-twilight"></div>
          <div className=${`stealth-veil ${hiddenDark ? 'on' : ''}`}></div>
          <div className=${`mist-border ${outOfBounds ? 'warn' : ''}`}></div>

          <div className="map-topbar">
            <div className="hud-left-cluster">
              <div className="mini-avatar">
                ${s.user?.avatar ? html`<img src=${s.user.avatar} alt="Me" />` : (s.user?.name || 'A')[0].toUpperCase()}
              </div>
              <div className=${`glass-pill ${isFinal20 ? 'danger' : ''}`}>${mm}:${ss}</div>
              <div className="glass-pill danger">${isShade ? 'SHADE' : isMastermind ? 'MIND' : `${shadeDist < 20 ? 148 : shadeDist < 45 ? 108 : 68} BPM`}</div>
              <div className=${`glass-pill ${accInfo.level === 'volt' ? 'volt' : accInfo.level === 'warn' ? 'warn' : accInfo.level === 'danger' ? 'danger' : ''}`}>
                ${accInfo.text}
              </div>
            </div>

            <div className="top-tools">
              <button type="button" className=${`icon-pill ${s.followGps ? 'on' : ''}`} onClick=${() => {
                s.followGps = true;
                if (me) mapEngine.focusOn(me.pos);
                notifyStore();
              }} title="Auto-Follow GPS"><${RawSvg} svg=${ICONS.target} /></button>

              <button type="button" className=${`icon-pill ${s.is3D ? 'on' : ''}`} onClick=${() => {
                s.is3D = !s.is3D;
                mapEngine.set3D(s.is3D);
                notifyStore();
              }}>${s.is3D ? '2.5D' : '2D'}</button>

              <button type="button" className=${`icon-pill ${s.showGridOverlay ? 'on' : ''}`} onClick=${() => {
                s.showGridOverlay = !s.showGridOverlay;
                renderMap(); notifyStore();
              }}>GRID</button>

              <button type="button" className="icon-pill" onClick=${() => {
                s.followGps = false;
                mapEngine.fitArena();
                notifyStore();
              }} title="Overview Full Arena">ALL</button>

              <button type="button" className="icon-pill" onClick=${() => {
                s.chatOpen = !s.chatOpen;
                if (s.chatOpen) s.unreadGameChat = 0;
                notifyStore();
              }}>
                <${RawSvg} svg=${ICONS.chat} />
                <span className=${`badge-dot ${s.unreadGameChat > 0 ? 'show' : ''}`}>${s.unreadGameChat}</span>
              </button>

              ${s.user?.isAdmin && html`
                <button type="button" className="icon-pill" onClick=${() => setModal('admin')} title="Admin Controls">
                  <${RawSvg} svg=${ICONS.crown} />
                </button>
              `}

              <button type="button" className="icon-pill danger" onClick=${() => setModal('leave')}>${T('btnLeaveGame')}</button>
            </div>
          </div>

          <!-- COTE Tactical Grid, Team Exam, Coin Keep Holders & Zone Floating Badges -->
          <div className="cote-hud-strip">
            <span className="cote-badge">GRID: <strong>${myCell ? myCell.id : '--'}</strong></span>
            ${(s.settings.gameMode === 'classic' || isY3V3) && s.designatedCellId && html`<span className="cote-badge spot">SPOT: <strong>${s.designatedCellId}</strong></span>`}
            ${isY3V3 && html`<span className="cote-badge">A: <strong>${s.teamScores.A}</strong> · B: <strong>${s.teamScores.B}</strong></span>`}
            ${isY3V3 && me && html`<span className="cote-badge">${me.isVip ? '★ VIP' : me.isGuard ? '🛡️ GUARD' : me.role === 'commander' ? `📡 CMDR${commanderVipDist !== null ? ` · VIP ${commanderVipDist}m` : ''}` : '🎯 AGENT'}</span>`}
            ${isPubg && html`<span className="cote-badge spot">ZONE: <strong>${s.safeZoneRadiusM}m</strong> · ALIVE: <strong>${s.players.filter((p) => p.role !== 'captured' && (p.hp ?? 100) > 0).length}</strong></span>`}
            ${isCoinKeep && html`
              <span className="cote-badge spot">
                HOLDERS: <strong>${coinHolders.length ? coinHolders.map((h) => h.name).join(', ') : '--'}</strong>
              </span>
            `}
            ${globalShutdown && html`<span className="cote-badge storm">GLOBAL GPS BLACKOUT!</span>`}
            ${s.zones.length > 0 && html`
              <span className=${`cote-badge ${myZone ? myZone.state : ''}`}>
                ${myZone ? `${myZone.id} · ${myZone.state.toUpperCase()}` : 'OUTER'}
              </span>
            `}
          </div>

          ${s.prepLeft > 0 && s.countdownDismissed && html`
            <button type="button" className="prep-float-pill" onClick=${toggleCountdownMinimized}>
              SCATTER: ${s.prepLeft}s · TAP
            </button>
          `}

          ${s.gate && html`
            <div className=${`gate-pill show ${s.gate.lastHope ? 'lasthope' : ''}`}>
              <span>${s.gate.lastHope ? 'FINAL 20% GATE — ANYONE CAN EXIT!' : 'VANGUARD GATE OPEN (3/3 ONLY)'}</span>
              <span>${s.gate.ttl}s</span>
            </div>
          `}

          ${s.chatOpen && html`
            <div className="game-chat-drawer show" id="gameChatDrawer">
              <div className="field-label">
                <span>SQUAD COMMS</span>
                <button className="icon-pill" type="button" onClick=${() => { s.chatOpen = false; notifyStore(); }} style=${{ padding: '2px 8px' }}>✕</button>
              </div>
              <div className="chat-feed" ref=${chatFeedRef}>
                ${!s.gameChat.length
                  ? html`<div className="chat-empty">No tactical alerts yet.</div>`
                  : s.gameChat.map((m) => html`
                      <div key=${m.id} className=${`chat-msg ${m.senderId === myId ? 'me' : ''} ${m.role === 'overwatch' ? 'ow' : ''}`}>
                        <div className="chat-meta">${m.senderId === myId ? 'You' : m.senderName}</div>
                        <div className="chat-bubble">${m.text}</div>
                      </div>
                    `)
                }
              </div>
              <div className="chat-quick-row">
                ${['Shade near me!', 'Heading to Vault A', 'Coin spotted!', 'Storm hazard — move!'].map((q) => html`
                  <button key=${q} type="button" className="chat-quick-btn" onClick=${() => sendGameChat(q)}>${q}</button>
                `)}
              </div>
              <div className="chat-input-row">
                <input className="inp" placeholder="Send tactical alert..." maxLength=${160} value=${chatText} onInput=${(e) => setChatText(e.target.value)} onKeyDown=${(e) => {
                  if (e.key === 'Enter') { sendGameChat(chatText); setChatText(''); }
                }} />
                <button className="chat-send-btn" type="button" onClick=${() => { sendGameChat(chatText); setChatText(''); }}>Send</button>
              </div>
            </div>
          `}
        </div>

        <div className="bottom-sheet">
          <div className="sheet-handle"></div>
          <div className="sheet-stats">
            <div>
              <div className="big-dist">${globalShutdown ? 'BLACKOUT' : jammed ? 'JAMMED' : nearest ? html`${nearest.arrow} ${Math.round(nearest.dist)} <small>m</small>` : html`-- <small>m</small>`}</div>
              <div className="sub-dist">
                ${globalShutdown ? `GPS off by ${s.globalShutdownBy}` : jammed ? 'Mastermind Interference' : nearest ? nearest.label : 'Scanning'} · <span style=${{ color: isShade ? 'var(--crimson)' : isMastermind ? '#c084fc' : 'var(--volt)', fontWeight: 800 }}>
                  ${isCoinKeep ? (me?.hasCoin ? T('coinHolder') : 'CHASER') : isY3V3 ? `CLASS ${me?.team || 'A'}${me?.isVip ? ' VIP' : ''}` : isPubg ? `KILLS: ${me?.kills || 0}` : T(me?.role || 'runner')}
                </span>
              </div>
            </div>
            <div className="score-pills">
              <div className="s-pill"><small>${isCoinKeep ? 'COIN' : isY3V3 ? 'MY TEAM' : isPubg ? 'HP' : T('pocket')}</small><strong>${isCoinKeep ? (me?.hasCoin ? 'YES' : 'NO') : isY3V3 ? (s.teamScores[me?.team] || 0) : isPubg ? (me?.hp ?? 100) : (me?.pocket || 0)}</strong></div>
              <div className="s-pill"><small>${isCoinKeep ? 'LOOT' : isY3V3 ? 'SPOT' : isPubg ? 'ARMOR' : T('vault')}</small><strong>${isCoinKeep ? `${cm}:${cs}` : isY3V3 ? `${s.spotHoldSec}/8s` : isPubg ? (me?.armor ?? 0) : `${me?.vaulted || 0}/3`}</strong></div>
            </div>
          </div>

          ${isPubg && html`
            <div className="aim-control-bar">
              <button type="button" className=${`chip ${s.useDeviceCompass ? 'on' : ''}`} onClick=${toggleDeviceCompassAim} style=${{ padding: '3px 8px', fontSize: '0.62rem' }}>
                ${s.useDeviceCompass ? 'COMPASS ON' : 'MANUAL AIM'}
              </button>
              <input type="range" min=${0} max=${359} value=${s.aimHeadingDeg} onInput=${(e) => setManualAimHeading(Number(e.target.value))} />
              <span className="aim-deg-readout">${s.aimHeadingDeg}°</span>
            </div>
          `}

          <div className="toast-line">
            <span>${s.toastText}</span>
            <span style=${{ color: 'var(--volt)', fontFamily: 'monospace', fontWeight: 800 }}>${cm}:${cs}</span>
          </div>

          ${isCoinKeep && me && (coinHolders.length > 0 || s.lootCrates.length > 0) && html`
            <div className="obj-quick-bar">
              ${coinHolders.filter((h) => h.id !== me.id && (now < s.radarRevealUntilTs || (!globalShutdown && (h.gpsHiddenUntil || 0) <= now))).map((h) => {
                const dist = Math.round(haversineM(me.pos, h.pos));
                const active = s.navTargetOverride?.kind === 'holder' && s.navTargetOverride?.id === h.id;
                return html`
                  <button key=${`oh-${h.id}`} type="button" className=${`obj-chip ${active ? 'on' : ''}`} onClick=${() => selectNavTarget({ kind: 'holder', id: h.id, pos: h.pos, label: `Holder: ${h.name}` })}>
                    🪙 ${h.name} · ${dist}m
                  </button>
                `;
              })}
              ${s.lootCrates.map((lc) => {
                const dist = Math.round(haversineM(me.pos, lc.pos));
                const active = s.navTargetOverride?.kind === 'loot' && s.navTargetOverride?.id === lc.id;
                return html`
                  <button key=${`ol-${lc.id}`} type="button" className=${`obj-chip ${active ? 'on' : ''}`} onClick=${() => selectNavTarget({ kind: 'loot', id: lc.id, pos: lc.pos, label: lc.label || 'Loot Crate' })}>
                    📦 ${lc.label || 'Loot'} · ${dist}m
                  </button>
                `;
              })}
            </div>
          `}

          ${!isPubg && !isCoinKeep && !isY3V3 && (s.coins.length > 0 || s.vaults.length > 0) && me && html`
            <div className="obj-quick-bar">
              ${s.coins.slice(0, 4).map((c, idx) => {
                const dist = Math.round(haversineM(me.pos, c.pos));
                const active = s.navTargetOverride?.kind === 'coin' && s.navTargetOverride?.id === c.id;
                return html`
                  <button key=${`oc-${c.id}`} type="button" className=${`obj-chip ${active ? 'on' : ''}`} onClick=${() => selectNavTarget({ kind: 'coin', id: c.id, pos: c.pos, label: `Coin #${idx + 1}` })}>
                    🪙 Coin · ${dist}m
                  </button>
                `;
              })}
              ${s.vaults.map((v) => {
                const dist = Math.round(haversineM(me.pos, v.pos));
                const active = s.navTargetOverride?.kind === 'vault' && s.navTargetOverride?.id === v.id;
                return html`
                  <button key=${`ov-${v.id}`} type="button" className=${`obj-chip ${active ? 'on' : ''}`} onClick=${() => selectNavTarget({ kind: 'vault', id: v.id, pos: v.pos, label: `Vault ${v.id}` })}>
                    🛡️ Vault ${v.id} · ${dist}m
                  </button>
                `;
              })}
            </div>
          `}

          <div className="tile-grid">
            ${tiles.map((t, idx) => html`
              <button key=${idx} type="button" className=${`act-tile ${t.variant}`} disabled=${t.disabled} onClick=${() => performGameAction(idx)}>
                <span className="ico">${t.ico}</span>
                <span className="lbl">${t.lbl}</span>
                <span className="sub">${t.sub}</span>
              </button>
            `)}
          </div>
        </div>

        <!-- Interactive Synchronized Start Countdown Modal (Never traps players waiting!) -->
        ${s.prepLeft > 0 && !s.countdownDismissed && html`
          <div className="modal-overlay show" id="countdownModal" style=${{ justifyContent: 'center', alignItems: 'center', textAlign: 'center' }}>
            <div className="pill-tag">${T('scatterTitle')}</div>
            <div className="countdown-num">${s.prepLeft}</div>
            <div className=${`role-reveal-pill ${isShade ? 'shade' : isMastermind ? 'mastermind' : ''}`}>
              ${isCoinKeep ? (me?.hasCoin ? T('coinHolder') : 'COIN CHASER') : T(me?.role || 'runner')}
            </div>
            <p className="hero-sub">
              ${isCoinKeep
                ? (me?.hasCoin
                    ? `You start with a Coin! Survive ${s.settings.durationMins}m without getting stolen. Use 30s GPS Hide wisely!`
                    : `Track & Steal from Coin Holders! Hold any Coin when the timer ends to win.`)
                : isY3V3
                  ? `Class ${me?.team || 'A'} · ${me?.isVip ? '★ VIP Leader (2× Spot speed)' : me?.isGuard ? '🛡️ Bodyguard (Shields VIP ≤20m)' : me?.role === 'commander' ? '📡 Commander (Linked to VIP — send orders!)' : '🎯 Field Agent — Tag rivals & hold Spot!'}`
                  : isShade
                    ? 'Wait for countdown, then hunt & Capture/Kill Runners!'
                    : isMastermind
                      ? 'You are THE MASTERMIND (4+ players)! Plant grid decoys, scan intel & jam rivals.'
                      : 'Runners scatter now! Tap any Coin on the map to navigate!'}
            </p>
            ${(s.isHost || s.user?.isAdmin) && s.settings.allowSkipTimer && html`
              <button className="cta-volt" id="skipTimerBtn" type="button" onClick=${skipCountdownTimer} style=${{ marginTop: '8px' }}>
                <span>${T('btnSkipTimer')}</span>
                <span className="arrows">&gt;&gt;&gt;</span>
              </button>
            `}
            <button className="btn-ghost" type="button" onClick=${toggleCountdownMinimized} style=${{ marginTop: '8px', borderColor: 'var(--volt)', color: 'var(--volt)' }}>
              Explore 2.5D Map While Timer Runs
            </button>
            <button className="btn-ghost" type="button" onClick=${() => leaveCurrentRoom('manual')} style=${{ marginTop: '6px' }}>
              ${T('btnLeaveGame')}
            </button>
          </div>
        `}

        <!-- Interactive Mastermind Tactical Grid Deck -->
        ${s.activeModal === 'mastermind' && isMastermind && html`
          <div className="modal-overlay show" id="mastermindModal">
            <div className="start-topbar">
              <div className="pill-tag" style=${{ borderColor: '#c084fc', color: '#e9d5ff' }}>MASTERMIND GRID DECK</div>
              <button className="icon-pill" type="button" onClick=${() => setModal(null)}>✕</button>
            </div>
            <p className="hero-sub">Tap any COTE Grid Cell (A1–F6) to plant a Decoy Signal, or trigger global interference.</p>

            <div className="cote-mini-grid">
              ${(s.grid?.cells || []).map((cell) => {
                const isSpot = cell.id === s.designatedCellId;
                const isMeCell = cell.id === myCell?.id;
                const occupants = Date.now() < s.mastermindScanUntilTs
                  ? s.players.filter((p) => p.role !== 'captured' && getGridCellForPos(p.pos, s.grid)?.id === cell.id)
                  : [];
                return html`
                  <button
                    key=${cell.id}
                    type="button"
                    disabled=${s.decoyCd > 0}
                    className=${`cote-cell-btn ${isSpot ? 'spot' : ''} ${isMeCell ? 'me' : ''}`}
                    onClick=${() => mastermindDeployDecoy(cell)}
                  >
                    <span>${cell.id}</span>
                    ${occupants.length > 0 && html`<small>${occupants.length}P</small>`}
                  </button>
                `;
              })}
            </div>

            <div style=${{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <button className="cta-volt" type="button" disabled=${s.scanCd > 0} onClick=${mastermindTriggerScan}>
                <span>${s.scanCd > 0 ? `SCAN (${s.scanCd}s)` : 'INTEL SCAN (8s)'}</span>
              </button>
              <button className="cta-volt" type="button" disabled=${s.jamCd > 0} onClick=${mastermindTriggerJam} style=${{ background: 'var(--crimson)', color: '#fff' }}>
                <span>${s.jamCd > 0 ? `JAM (${s.jamCd}s)` : 'JAM RADAR (10s)'}</span>
              </button>
            </div>

            ${Date.now() < s.mastermindScanUntilTs && html`
              <div className="card">
                <div className="field-label">LIVE PLAYER DOSSIER</div>
                ${s.players.map((p) => {
                  const pc = getGridCellForPos(p.pos, s.grid);
                  return html`<div key=${p.id} style=${{ fontSize: '0.72rem', display: 'flex', justifyContent: 'space-between' }}>
                    <span>${p.name} (${p.role.toUpperCase()})</span>
                    <strong>${pc ? pc.id : '--'} · ${p.pocket}🪙</strong>
                  </div>`;
                })}
              </div>
            `}
          </div>
        `}

        <!-- Leave Confirmation Modal -->
        ${s.activeModal === 'leave' && html`
          <div className="modal-overlay show" style=${{ justifyContent: 'center', alignItems: 'center', textAlign: 'center' }}>
            <h2 style=${{ fontSize: '1.3rem' }}>Leave Match?</h2>
            <p className="hero-sub">Leaving now removes you from the live room and discards pocket coins.</p>
            <button className="cta-volt" type="button" onClick=${() => leaveCurrentRoom('manual')} style=${{ background: 'var(--crimson)', color: '#fff', boxShadow: 'none' }}>
              <span>CONFIRM LEAVE</span>
              <span className="arrows">&gt;&gt;&gt;</span>
            </button>
            <button className="btn-ghost" type="button" onClick=${() => setModal(null)}>Stay in Match</button>
          </div>
        `}

        <!-- End Match Certificate Modal -->
        ${s.activeModal === 'cert' && s.certInfo && html`
          <div className="modal-overlay show" id="certModal">
            <div className="start-topbar">
              <div className="pill-tag">${T('certTitle')}</div>
              <span className="glass-pill volt">${s.certInfo.outcome}</span>
            </div>
            <canvas ref=${certCanvasRef} width=${720} height=${900} className="cert-preview"></canvas>
            <button className="cta-volt" type="button" onClick=${() => {
              const link = document.createElement('a');
              link.download = `wilderness-certificate-${s.roomCode}.png`;
              link.href = certCanvasRef.current.toDataURL('image/png');
              link.click();
            }}>
              <span>${T('downloadPng')}</span>
              <span className="arrows">&gt;&gt;&gt;</span>
            </button>
            <button className="btn-ghost" type="button" onClick=${() => {
              certCanvasRef.current?.toBlob(async (blob) => {
                if (navigator.share && blob) {
                  const file = new File([blob], 'certificate.png', { type: 'image/png' });
                  try { await navigator.share({ title: APP_CONFIG.GAME_NAME, files: [file] }); } catch { /* cancelled */ }
                }
              });
            }}>${T('shareCert')}</button>
            ${s.certInfo.outcome === 'ESCAPED' && html`
              <button className="btn-ghost" type="button" style=${{ borderColor: 'var(--volt)', color: 'var(--volt)' }} onClick=${() => {
                if (me) me.role = 'overwatch';
                setModal(null);
                s.toastText = 'OVERWATCH MODE: Tap 2.5D grid to drop beacons!';
                renderMap(); notifyStore();
              }}>${T('enterOw')}</button>
            `}
            <button className="btn-ghost" type="button" onClick=${() => leaveCurrentRoom('manual')}>${T('backLobby')}</button>
          </div>
        `}
      </div>
    </section>
  `;
}
