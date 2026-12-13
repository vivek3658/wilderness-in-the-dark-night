// Reactive React 18 Global Modals: Watchdog Bar, Interactive Popups, Theme Customizer, Admin Panel, Invite QR & Camera Scan

import { html, useStore, useRef, useEffect, RawSvg } from './react-env.js';
import { NIGHT_THEMES } from '../utils/themes.js';
import { generateQrSvg } from '../utils/qr.js';
import { buildInviteUrl, copyTextSafely, triggerNativeShare, startQrScanner, stopQrScanner } from '../components/qrModal.js';
import { dismissPopup, showInteractivePopup } from '../components/notifications.js';
import { formatAccuracyBadge } from '../services/gps.js';
import { ICONS } from '../components/icons.js';
import {
  setModal,
  setUiPrefs,
  retryGpsNow,
  joinLobbyRoom,
  adminSpawnBonusCoin,
  adminOpenGateNow,
  adminRotateZonesNow,
  adminSkipPrepNow
} from './GameEngine.js';

export function GpsWatchdogBar() {
  const s = useStore();
  const wd = s.gpsWatchdogState;
  if (!wd?.shouldAlert) return null;

  return html`
    <div className="gps-watchdog-bar show" id="gpsWatchdogBar">
      <span>${wd.reason || 'LOCATION OFF'}! Leaving lobby in ${wd.remainingSec}s — turn GPS back ON!</span>
      <button className="chip on" type="button" onClick=${retryGpsNow} style=${{ padding: '4px 9px', flexShrink: 0 }}>
        Retry GPS
      </button>
    </div>
  `;
}

export function PopupStack() {
  const s = useStore();
  return html`
    <div className="popup-stack" id="popupStack">
      ${s.popups.map((p) => html`
        <div key=${p.id} className=${`event-popup in ${p.variant || 'volt'}`}>
          <div className="ep-ico">${p.icon || '⚡'}</div>
          <div className="ep-body">
            <div className="ep-title">${p.title}</div>
            ${p.message && html`<div className="ep-msg">${p.message}</div>`}
          </div>
          ${p.actionLabel && p.onAction && html`
            <button className="ep-act" type="button" onClick=${() => { p.onAction(); dismissPopup(p.id); }}>
              ${p.actionLabel}
            </button>
          `}
          <button className="ep-close" type="button" onClick=${() => dismissPopup(p.id)}>✕</button>
        </div>
      `)}
    </div>
  `;
}

export function ThemeModal() {
  const s = useStore();
  if (s.activeModal !== 'theme') return null;

  return html`
    <div className="modal-overlay show" id="themeModal">
      <div className="start-topbar">
        <div className="pill-tag">NIGHT THEME & UI</div>
        <button className="icon-pill" type="button" onClick=${() => setModal(null)}>✕</button>
      </div>
      <h2 style=${{ fontSize: '1.2rem', fontWeight: 900 }}>Customize Night Experience</h2>
      <div className="theme-grid">
        ${Object.values(NIGHT_THEMES).map((t) => html`
          <button
            key=${t.id}
            type="button"
            className=${`theme-swatch ${s.uiPrefs.themeId === t.id ? 'on' : ''}`}
            onClick=${() => setUiPrefs({ themeId: t.id })}
          >
            <div className="swatch-dots">
              <span className="swatch-dot" style=${{ background: t.vars['--bg'] }}></span>
              <span className="swatch-dot" style=${{ background: t.accentHex }}></span>
              <span className="swatch-dot" style=${{ background: t.dangerHex }}></span>
            </div>
            <div style=${{ fontSize: '0.78rem', fontWeight: 900 }}>${t.name}</div>
            <div style=${{ fontSize: '0.64rem', color: 'var(--muted)' }}>${t.desc}</div>
          </button>
        `)}
      </div>
      <div className="card">
        <div className="field-label">Night Screen Dimmer</div>
        <div className="chip-grid">
          <button type="button" className=${`chip ${s.uiPrefs.nightDimmer === 'oled' ? 'on' : ''}`} onClick=${() => setUiPrefs({ nightDimmer: 'oled' })}>OLED Ultra-Dark</button>
          <button type="button" className=${`chip ${s.uiPrefs.nightDimmer === 'standard' ? 'on' : ''}`} onClick=${() => setUiPrefs({ nightDimmer: 'standard' })}>Standard Night</button>
        </div>
      </div>
      <div className="card">
        <div className="field-label">Hub Card Density</div>
        <div className="chip-grid">
          <button type="button" className=${`chip ${s.uiPrefs.cardLayout === 'arcade' ? 'on' : ''}`} onClick=${() => setUiPrefs({ cardLayout: 'arcade' })}>Ludo Big Box</button>
          <button type="button" className=${`chip ${s.uiPrefs.cardLayout === 'compact' ? 'on' : ''}`} onClick=${() => setUiPrefs({ cardLayout: 'compact' })}>Compact Grid</button>
        </div>
      </div>
    </div>
  `;
}

export function AdminModal() {
  const s = useStore();
  if (s.activeModal !== 'admin' || !s.user?.isAdmin) return null;

  return html`
    <div className="modal-overlay show" id="adminModal">
      <div className="start-topbar">
        <div className="pill-tag admin"><${RawSvg} svg=${ICONS.crown} /> ADMIN COMMAND</div>
        <button className="icon-pill" type="button" onClick=${() => setModal(null)}>✕</button>
      </div>
      <h2 style=${{ fontSize: '1.2rem', fontWeight: 900 }}>Live Match & System Controls</h2>
      <div className="card">
        <div className="field-label">Session Telemetry</div>
        <div style=${{ fontSize: '0.74rem', color: '#cbd5e1', lineHeight: 1.55 }}>
          <div>Backend: ${s.backendMode.toUpperCase()}</div>
          <div>Room: ${s.roomCode || 'None'}</div>
          <div>Players: ${s.players.length || s.roster.length}</div>
          <div>GPS: ${formatAccuracyBadge(s.myGps.accuracy, s.myGps.calibrated).text}</div>
        </div>
      </div>
      <div className="card">
        <div className="field-label">Live Match Actions</div>
        <button className="btn-ghost" type="button" onClick=${adminSpawnBonusCoin}>Drop Bonus Coin Now</button>
        <button className="btn-ghost" type="button" onClick=${adminOpenGateNow}>Open 30s Exit Gate Now</button>
        <button className="btn-ghost" type="button" onClick=${adminRotateZonesNow}>Rotate Tactical Zones & Grid Spot</button>
        <button className="btn-ghost" type="button" onClick=${adminSkipPrepNow}>Force Skip Prep Countdown</button>
      </div>
    </div>
  `;
}

export function InviteModal() {
  const s = useStore();
  if (s.activeModal !== 'invite') return null;

  const link = buildInviteUrl(s.roomCode);
  const qrSvg = generateQrSvg(link, { fg: '#0c0e13', bg: '#ffffff', quiet: 3 });
  const waUrl = `https://wa.me/?text=${encodeURIComponent(`Join "${s.settings.matchName}" in WILDERNESS IN THE DARK NIGHT! Code: ${s.roomCode} -> ${link}`)}`;

  return html`
    <div className="modal-overlay show" id="inviteModal" style=${{ justifyContent: 'center', textAlign: 'center' }}>
      <div className="start-topbar">
        <div className="pill-tag">INVITE SQUAD</div>
        <button className="icon-pill" type="button" onClick=${() => setModal(null)}>✕</button>
      </div>
      <h2 style=${{ fontSize: '1.2rem', fontWeight: 900 }}>Scan QR or Share Link</h2>
      <div className="qr-box" dangerouslySetInnerHTML=${{ __html: qrSvg }}></div>
      <div className="invite-code-box">${s.roomCode}</div>
      <input className="inp" readOnly value=${link} style=${{ fontSize: '0.74rem', textAlign: 'center' }} />
      <button className="cta-volt" type="button" onClick=${async () => {
        await copyTextSafely(link);
        showInteractivePopup({ title: 'Invite Link Copied!', message: 'Share it anywhere with your squad.', icon: '🔗', variant: 'volt', sound: 'click' });
      }}>
        <span>COPY INVITE LINK</span>
        <span className="arrows">&gt;&gt;&gt;</span>
      </button>
      <button className="btn-ghost" type="button" onClick=${() => triggerNativeShare(s.roomCode, s.settings.matchName)}>Share via System Sheet</button>
      <a className="btn-ghost" href=${waUrl} target="_blank" rel="noopener noreferrer">Share on WhatsApp</a>
    </div>
  `;
}

export function QrScanModal() {
  const s = useStore();
  const active = s.activeModal === 'qrScan';
  const startedRef = useRef(false);

  useEffect(() => {
    if (active && !startedRef.current) {
      startedRef.current = true;
      startQrScanner((roomCode) => {
        startedRef.current = false;
        s.isHost = false;
        setModal(null);
        joinLobbyRoom(roomCode);
      });
    } else if (!active && startedRef.current) {
      startedRef.current = false;
      stopQrScanner();
    }
  }, [active]);

  if (!active) return null;

  return html`
    <div className="modal-overlay show" id="qrScanModal" style=${{ justifyContent: 'center', textAlign: 'center' }}>
      <div className="start-topbar">
        <div className="pill-tag">SCAN QR INVITE</div>
        <button className="icon-pill" type="button" onClick=${() => { stopQrScanner(); setModal(null); }}>✕</button>
      </div>
      <div className="qr-video-wrap">
        <video id="qrVideo" playsInline muted></video>
      </div>
      <p className="hero-sub" id="qrScanStatus">Starting camera...</p>
      <button className="btn-ghost" type="button" onClick=${() => { stopQrScanner(); setModal(null); }}>Enter Code Manually</button>
    </div>
  `;
}
