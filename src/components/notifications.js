// Interactive Game Popups & Event Notification Banner System
// Shows animated popups with optional 1-tap actions (Focus Map, Open Chat, etc.)

import { sfx } from '../services/audio.js';

export function vibrate(pattern = 60) {
  try {
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(pattern);
    }
  } catch { /* ignore */ }
}

export function showInteractivePopup({
  title,
  message = '',
  icon = '⚡',
  variant = 'volt', // 'volt' | 'crimson' | 'info'
  actionLabel = '',
  onAction = null,
  durationMs = 4200,
  sound = null
}) {
  const stack = document.getElementById('popupStack');
  if (!stack) return;

  if (sound && sfx[sound]) sfx[sound]();

  // Keep max 2 popups stacked cleanly on small screens
  while (stack.children.length >= 2) {
    stack.firstElementChild.remove();
  }

  const card = document.createElement('div');
  card.className = `event-popup ${variant}`;
  card.innerHTML = `
    <div class="ep-ico">${icon}</div>
    <div class="ep-body">
      <div class="ep-title"></div>
      ${message ? '<div class="ep-msg"></div>' : ''}
    </div>
    ${actionLabel ? `<button class="ep-act" type="button">${actionLabel}</button>` : ''}
    <button class="ep-close" type="button" aria-label="Dismiss">✕</button>
  `;

  card.querySelector('.ep-title').textContent = title;
  if (message) card.querySelector('.ep-msg').textContent = message;

  const dismiss = () => {
    card.classList.add('out');
    setTimeout(() => card.remove(), 200);
  };

  card.querySelector('.ep-close').onclick = dismiss;
  if (actionLabel && onAction) {
    card.querySelector('.ep-act').onclick = () => {
      onAction();
      dismiss();
    };
  }

  stack.appendChild(card);
  requestAnimationFrame(() => card.classList.add('in'));

  if (durationMs > 0) {
    setTimeout(() => {
      if (card.isConnected) dismiss();
    }, durationMs);
  }
}
