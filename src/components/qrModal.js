// Invite Share + QR Code Generator + Camera-Optional QR Join Helpers

import { generateQrSvg } from '../utils/qr.js';
import { normalizeRoomCode, isValidRoomCode } from '../utils/game-rules.js';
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

export async function decodeQrFromImageFile(file, onDetectedRoomCode, onError) {
  if (!file) return;
  if (!('BarcodeDetector' in window)) {
    onError?.('QR image decode not supported in this browser. Paste the invite link or room code instead.');
    return;
  }
  try {
    const bmp = await createImageBitmap(file);
    const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
    const codes = await detector.detect(bmp);
    bmp.close?.();
    if (!codes.length) {
      onError?.('No QR code found in that image. Try entering the room code directly.');
      return;
    }
    const room = normalizeRoomCode(codes[0].rawValue);
    if (!isValidRoomCode(room)) {
      onError?.(`Unrecognized room code in QR (${room || 'empty'}).`);
      return;
    }
    showInteractivePopup({ title: 'QR Image Read!', message: `Joining ${room}`, icon: '📷', variant: 'volt', sound: 'coin' });
    onDetectedRoomCode(room);
  } catch {
    onError?.('Could not read QR image. Enter room code manually.');
  }
}

export async function startQrScanner(onDetectedRoomCode) {
  const modal = document.getElementById('qrScanModal');
  const video = document.getElementById('qrVideo');
  const statusEl = document.getElementById('qrScanStatus');
  modal.classList.add('show');

  if (!navigator.mediaDevices?.getUserMedia) {
    statusEl.textContent = 'No camera detected. Use "Upload QR Screenshot" or paste the invite code.';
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
              if (isValidRoomCode(room)) {
                stopQrScanner();
                showInteractivePopup({ title: 'QR Code Scanned!', message: `Joining ${room}`, icon: '📷', variant: 'volt', sound: 'coin' });
                onDetectedRoomCode(room);
                return;
              }
            }
          }
        } catch { /* ignore */ }
        scanRaf = requestAnimationFrame(loop);
      };
      scanRaf = requestAnimationFrame(loop);
    } else {
      statusEl.textContent = 'Live camera QR scan unavailable on this browser — paste the invite link or enter the room code.';
    }
  } catch {
    statusEl.textContent = 'Camera unavailable or blocked. Paste the invite link or upload a QR screenshot instead.';
  }
}
