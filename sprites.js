// Sleek modern GPS game markers matching the 3-color palette:
// Obsidian (#0c0e13), Electric Volt Lime (#c6ff33), Alert Crimson (#ff3b5c).

export function playerMarkerHtml(role, isMe, pocket, label) {
  const isShade = role === 'shade';
  const isVanguard = role === 'vanguard';
  const cls = isShade ? 'crimson' : (isMe || isVanguard) ? 'volt' : '';
  const tagText = isMe
    ? (isShade ? 'You (Shade)' : pocket > 0 ? `You · ${pocket}🪙` : 'You')
    : (isShade ? 'SHADE' : pocket > 0 ? `${label} · ${pocket}🪙` : label);

  return `
    <div class="map-tag-wrap">
      <div class="map-pill-label ${cls}">${tagText}</div>
      <div class="map-orb ${cls}"></div>
    </div>`;
}

export function coinMarkerHtml() {
  return `
    <div class="map-tag-wrap">
      <div class="map-pill-label volt">COIN</div>
      <svg width="26" height="26" viewBox="0 0 26 26" xmlns="http://www.w3.org/2000/svg">
        <circle cx="13" cy="13" r="11" fill="rgba(198,255,51,0.28)"/>
        <circle cx="13" cy="13" r="8" fill="#c6ff33" stroke="#0c0e13" stroke-width="2"/>
        <text x="13" y="16.5" font-size="10" font-weight="900" text-anchor="middle" fill="#0c0e13" font-family="sans-serif">$</text>
      </svg>
    </div>`;
}

export function vaultMarkerHtml(id) {
  return `
    <div class="map-tag-wrap">
      <div class="map-pill-label">VAULT ${id}</div>
      <svg width="30" height="30" viewBox="0 0 30 30" xmlns="http://www.w3.org/2000/svg">
        <rect x="3" y="3" width="24" height="24" rx="7" fill="#151821" stroke="#c6ff33" stroke-width="2.4"/>
        <path d="M11 14 V11.5 C11 9.5 19 9.5 19 11.5 V14" stroke="#c6ff33" stroke-width="2" fill="none"/>
        <rect x="10" y="14" width="10" height="8" rx="2" fill="#c6ff33"/>
      </svg>
    </div>`;
}

export function gateMarkerHtml(lastHope, ttl) {
  const cls = lastHope ? 'crimson' : 'volt';
  const stroke = lastHope ? '#ff3b5c' : '#c6ff33';
  return `
    <div class="map-tag-wrap">
      <div class="map-pill-label ${cls}">${lastHope ? 'ANYONE EXIT' : 'EXIT'} · ${ttl}s</div>
      <svg width="36" height="36" viewBox="0 0 36 36" xmlns="http://www.w3.org/2000/svg">
        <circle cx="18" cy="18" r="15" fill="rgba(12,14,19,0.88)" stroke="${stroke}" stroke-width="3" stroke-dasharray="6 3"/>
        <path d="M13 18 H23 M19 13 L24 18 L19 23" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
      </svg>
    </div>`;
}
