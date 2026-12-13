// Reactive Interactive Game Popups & Event Notification Banner System
import { store, notifyStore } from '../state/store.js';
import { sfx } from '../services/audio.js';

export function vibrate(pattern = 60) {
  try {
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(pattern);
    }
  } catch { /* ignore */ }
}

export function dismissPopup(id) {
  store.popups = store.popups.filter((p) => p.id !== id);
  notifyStore();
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
  if (sound && sfx[sound]) sfx[sound]();
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const next = [...store.popups, { id, title, message, icon, variant, actionLabel, onAction }];
  store.popups = next.slice(-2);
  notifyStore();

  if (durationMs > 0) {
    setTimeout(() => dismissPopup(id), durationMs);
  }
}
