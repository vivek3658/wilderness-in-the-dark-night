// Gamified 2.5D COTE Tactical GPS Markers

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

export function playerMarkerHtml(role, isMe, pocket, label, headingDeg = 0, isCoinHolder = false) {
  const isShade = role === 'shade';
  const isMastermind = role === 'mastermind';
  const isVanguard = role === 'vanguard';
  const cls = isShade ? 'crimson' : isMastermind ? 'indigo' : isCoinHolder ? 'amber' : (isMe || isVanguard) ? 'volt' : '';
  const safeLabel = escapeHtml(label);
  const tagText = isCoinHolder
    ? (isMe ? `You · COIN HOLDER 🪙` : `COIN · ${safeLabel}`)
    : isMe
      ? (isShade ? 'You (Shade)' : isMastermind ? 'You (Mastermind)' : pocket > 0 ? `You · ${pocket}🪙` : 'You')
      : (isShade ? 'SHADE' : isMastermind ? 'MASTERMIND' : pocket > 0 ? `${safeLabel} · ${pocket}🪙` : safeLabel);

  return `
    <div class="map-tag-wrap is-25d">
      <div class="map-pill-label ${cls}">${tagText}</div>
      <div class="puck-25d ${cls}" style="--hdg:${Math.round(headingDeg || 0)}deg">
        <div class="puck-cone ${cls}"></div>
        <div class="puck-shadow"></div>
        <div class="puck-core ${cls}"></div>
      </div>
    </div>`;
}

export function coinMarkerHtml(isDecoy = false) {
  return `
    <div class="map-tag-wrap is-25d coin-float">
      <div class="map-pill-label ${isDecoy ? 'indigo' : 'volt'}">${isDecoy ? 'SIGNAL?' : 'COIN'}</div>
      <div class="coin-25d">
        <svg width="28" height="28" viewBox="0 0 28 28" xmlns="http://www.w3.org/2000/svg">
          <ellipse cx="14" cy="24" rx="8" ry="2.6" fill="rgba(0,0,0,0.55)"/>
          <circle cx="14" cy="13" r="11" fill="${isDecoy ? 'rgba(168,85,247,0.28)' : 'rgba(198,255,51,0.22)'}"/>
          <circle cx="14" cy="13" r="8.5" fill="${isDecoy ? '#a855f7' : '#c6ff33'}" stroke="#0c0e13" stroke-width="2"/>
          <text x="14" y="16.8" font-size="10.5" font-weight="900" text-anchor="middle" fill="#0c0e13" font-family="sans-serif">$</text>
        </svg>
      </div>
    </div>`;
}

export function lootCrateHtml() {
  return `
    <div class="map-tag-wrap is-25d coin-float">
      <div class="map-pill-label amber">MYSTERY LOOT</div>
      <svg width="32" height="32" viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg">
        <ellipse cx="16" cy="28" rx="9" ry="2.8" fill="rgba(0,0,0,0.6)"/>
        <rect x="5" y="5" width="22" height="20" rx="5" fill="#1e1b2e" stroke="#f59e0b" stroke-width="2.4"/>
        <path d="M5 13 H27 M16 5 V25" stroke="#fbbf24" stroke-width="2"/>
        <circle cx="16" cy="13" r="3.2" fill="#fbbf24"/>
      </svg>
    </div>`;
}

export function vaultMarkerHtml(id) {
  const safeId = escapeHtml(id);
  return `
    <div class="map-tag-wrap is-25d">
      <div class="map-pill-label">VAULT ${safeId}</div>
      <svg width="34" height="36" viewBox="0 0 34 36" xmlns="http://www.w3.org/2000/svg">
        <ellipse cx="17" cy="32" rx="11" ry="3" fill="rgba(0,0,0,0.6)"/>
        <polygon points="17,2 30,9 30,24 17,31 4,24 4,9" fill="#151821" stroke="#c6ff33" stroke-width="2.2"/>
        <path d="M12.5 16 V13 C12.5 10.6 21.5 10.6 21.5 13 V16" stroke="#c6ff33" stroke-width="2" fill="none"/>
        <rect x="11.5" y="16" width="11" height="8.5" rx="2" fill="#c6ff33"/>
      </svg>
    </div>`;
}

export function gateMarkerHtml(lastHope, ttl) {
  const cls = lastHope ? 'crimson' : 'volt';
  const stroke = lastHope ? '#ff3b5c' : '#c6ff33';
  return `
    <div class="map-tag-wrap is-25d">
      <div class="map-pill-label ${cls}">${lastHope ? 'ANYONE EXIT' : 'EXIT'} · ${ttl}s</div>
      <svg width="40" height="40" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg">
        <ellipse cx="20" cy="35" rx="12" ry="3.2" fill="rgba(0,0,0,0.6)"/>
        <circle cx="20" cy="19" r="15" fill="rgba(12,14,19,0.9)" stroke="${stroke}" stroke-width="3" stroke-dasharray="6 3"/>
        <path d="M14 19 H26 M21 14 L26 19 L21 24" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
      </svg>
    </div>`;
}

export function overwatchPingHtml() {
  return `
    <div class="map-tag-wrap is-25d">
      <div class="map-pill-label volt">OVERWATCH PING</div>
      <div class="puck-25d volt"><div class="puck-shadow"></div><div class="puck-core volt"></div></div>
    </div>`;
}

export function designatedSpotHtml(cellId) {
  return `
    <div class="map-tag-wrap">
      <div class="map-pill-label amber">SPOT ${escapeHtml(cellId)}</div>
    </div>`;
}
