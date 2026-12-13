// Generates a downloadable PNG certificate matching the 3-color palette:
// Obsidian (#0c0e13), Electric Volt Lime (#c6ff33), Alert Crimson (#ff3b5c).

export async function renderCertificateCanvas(canvasEl, info) {
  const ctx = canvasEl.getContext('2d');
  const W = canvasEl.width;
  const H = canvasEl.height;

  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#181c26');
  bg.addColorStop(1, '#0c0e13');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = '#c6ff33';
  ctx.lineWidth = 5;
  ctx.strokeRect(20, 20, W - 40, H - 40);
  ctx.strokeStyle = 'rgba(198, 255, 51, 0.25)';
  ctx.lineWidth = 2;
  ctx.strokeRect(32, 32, W - 64, H - 64);

  ctx.fillStyle = '#c6ff33';
  ctx.font = 'bold 17px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('OFFICIAL NIGHT EXAM CERTIFICATE', W / 2, 74);

  ctx.fillStyle = '#ffffff';
  ctx.font = '900 26px sans-serif';
  ctx.fillText(info.gameName || 'WILDERNESS IN THE DARK NIGHT', W / 2, 112);

  const r = 74;
  const cx = W / 2;
  const cy = 222;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fillStyle = '#0c0e13';
  ctx.fill();
  ctx.clip();

  if (info.avatarDataUrl) {
    await new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        ctx.drawImage(img, cx - r, cy - r, r * 2, r * 2);
        resolve();
      };
      img.onerror = resolve;
      img.src = info.avatarDataUrl;
    });
  } else {
    ctx.fillStyle = '#c6ff33';
    ctx.font = 'bold 54px sans-serif';
    ctx.fillText((info.playerName || 'A')[0].toUpperCase(), cx, cy + 18);
  }
  ctx.restore();

  ctx.strokeStyle = '#c6ff33';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(cx, cy, r + 2, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = '800 34px sans-serif';
  ctx.fillText(info.playerName || 'Survivor', W / 2, 352);

  const badgeCol = info.outcome === 'ESCAPED' ? '#c6ff33' : '#ff3b5c';
  ctx.fillStyle = badgeCol;
  ctx.fillRect(W / 2 - 175, 376, 350, 44);
  ctx.fillStyle = info.outcome === 'ESCAPED' ? '#0c0e13' : '#ffffff';
  ctx.font = '900 20px monospace';
  ctx.fillText(`${info.outcome} · ${info.role}`, W / 2, 405);

  ctx.fillStyle = 'rgba(255,255,255,0.04)';
  ctx.fillRect(68, 452, W - 136, 210);
  ctx.strokeStyle = 'rgba(255,255,255,0.1)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(68, 452, W - 136, 210);

  ctx.textAlign = 'left';
  ctx.font = 'bold 20px monospace';
  const rows = [
    ['ROOM INVITE CODE', info.roomCode || 'NIGHT-404'],
    ['COINS VAULTED', `${info.vaulted ?? 0} / 3`],
    ['HIDDEN SHADE', info.shadeName || 'Unknown'],
    ['DATE', new Date().toLocaleDateString()]
  ];
  rows.forEach(([k, v], idx) => {
    const ry = 498 + idx * 44;
    ctx.fillStyle = '#8e95a5';
    ctx.fillText(k, 96, ry);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'right';
    ctx.fillText(v, W - 96, ry);
    ctx.textAlign = 'left';
  });

  ctx.textAlign = 'center';
  ctx.fillStyle = '#8e95a5';
  ctx.font = '15px monospace';
  ctx.fillText('WILDERNESS IN THE DARK NIGHT · VERIFIED RECORD', W / 2, H - 56);
}
