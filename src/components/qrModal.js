// Invite Share + QR Code Generator & Camera QR Scanner Modal

import { generateQrSvg } from '../utils/qr.js';
import { normalizeRoomCode } from '../utils/game-rules.js';
import { showInteractivePopup } from './notifications.js';

let scanStream = null;
let scanRaf = null;

export function buildInviteUrl(roomCode) {
  return `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(roomCode)}`;
}

export async function copyTextSafely(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fallback below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function openInviteModal(roomCode, matchName) {
  const link = buildInviteUrl(roomCode);
  const modal = document.getElementById('inviteModal');
  document.getElementById('inviteModalCode').textContent = roomCode;
  document.getElementById('inviteLinkInput').value = link;
  document.getElementById('qrContainer').innerHTML = generateQrSvg(link, { fg: '#0c0e13', bg: '#ffffff', quiet: 3 });

  const waUrl = `https://wa.me/?text=${encodeURIComponent(`Join "${matchName}" in WILDERNESS IN THE DARK NIGHT! Code: ${roomCode} -> ${link}`)}`;
  document.getElementById('waShareBtn').href = waUrl;

  modal.classList.add('show');
}

export async function triggerNativeShare(roomCode, matchName) {
  const link = buildInviteUrl(roomCode);
  if (navigator.share) {
    try {
      await navigator.share({
        title: 'WILDERNESS IN THE DARK NIGHT',
        text: `Join "${matchName}"! Room Code: ${roomCode}`,
        url: link
      });
      return true;
    } catch (err) {
      if (err?.name === 'AbortError') return true;
    }
  }
  openInviteModal(roomCode, matchName);
  return false;
}

export function stopQrScanner() {
  if (scanRaf) {
    cancelAnimationFrame(scanRaf);
    scanRaf = null;
  }
  if (scanStream) {
    scanStream.getTracks().forEach((t) => t.stop());
    scanStream = null;
  }
  const modal = document.getElementById('qrScanModal');
  if (modal) modal.classList.remove('show');
}

export async function startQrScanner(onDetectedRoomCode) {
  const modal = document.getElementById('qrScanModal');
  const video = document.getElementById('qrVideo');
  const statusEl = document.getElementById('qrScanStatus');
  modal.classList.add('show');

  if (!navigator.mediaDevices?.getUserMedia) {
    statusEl.textContent = 'Camera access unavailable here. Paste the invite link or code instead.';
    return;
  }

  try {
    scanStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false
    });
    video.srcObject = scanStream;
    await video.play();

    if ('BarcodeDetector' in window) {
      const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      statusEl.textContent = 'Point camera at friend’s Lobby QR code...';

      const loop = async () => {
        if (!scanStream) return;
        try {
          if (video.readyState >= 2) {
            const codes = await detector.detect(video);
            if (codes.length > 0) {
              const room = normalizeRoomCode(codes[0].rawValue);
              if (room.length >= 4) {
                stopQrScanner();
                showInteractivePopup({ title: 'QR Code Scanned!', message: `Joining ${room}`, icon: '📷', variant: 'volt', sound: 'coin' });
                onDetectedRoomCode(room);
                return;
              }
            }
          }
        } catch { /* ignore frame error */ }
        scanRaf = requestAnimationFrame(loop);
      };
      scanRaf = requestAnimationFrame(loop);
    } else {
      statusEl.textContent = 'In-browser QR detection unsupported on this browser — use your phone Camera app to scan the QR directly, or paste the invite link.';
    }
  } catch {
    statusEl.textContent = 'Camera permission denied. Paste invite link or enter room code manually.';
  }
}
