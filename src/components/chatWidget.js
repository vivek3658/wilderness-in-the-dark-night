// Lobby & In-Game Tactical Chat Controller

import { store } from '../state/store.js';
import { sfx } from '../services/audio.js';

export function appendChatMessage(targetList, msg) {
  if (!msg || !msg.text) return false;
  if (msg.id && targetList.some((m) => m.id === msg.id)) return false;
  targetList.push({
    id: msg.id || `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    senderId: msg.senderId || '',
    senderName: msg.senderName || 'Player',
    role: msg.role || '',
    text: String(msg.text).slice(0, 180),
    ts: msg.ts || Date.now()
  });
  if (targetList.length > 60) targetList.shift();
  return true;
}

export function renderChatFeed(containerEl, messages, myUserId) {
  if (!containerEl) return;
  if (!messages.length) {
    containerEl.innerHTML = `<div class="chat-empty">No messages yet. Say hello or coordinate strategy!</div>`;
    return;
  }

  containerEl.innerHTML = '';
  for (const m of messages) {
    const isMe = m.senderId === myUserId;
    const isOw = m.role === 'overwatch';
    const row = document.createElement('div');
    row.className = `chat-msg ${isMe ? 'me' : ''} ${isOw ? 'ow' : ''}`;

    const meta = document.createElement('div');
    meta.className = 'chat-meta';
    const timeStr = new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    meta.textContent = `${isMe ? 'You' : m.senderName}${isOw ? ' · OVERWATCH' : ''} · ${timeStr}`;

    const body = document.createElement('div');
    body.className = 'chat-bubble';
    body.textContent = m.text;

    row.appendChild(meta);
    row.appendChild(body);
    containerEl.appendChild(row);
  }
  containerEl.scrollTop = containerEl.scrollHeight;
}

export function bindChatControls({
  feedEl,
  inputEl,
  sendBtn,
  quickChipsSelector,
  getList,
  onSend
}) {
  const sendNow = (overrideText = null) => {
    const text = (overrideText !== null ? overrideText : inputEl.value).trim();
    if (!text) return;
    if (overrideText === null) inputEl.value = '';
    sfx.chat();
    onSend(text);
    renderChatFeed(feedEl, getList(), store.user?.id);
  };

  sendBtn.onclick = () => sendNow();
  inputEl.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendNow();
    }
  };

  if (quickChipsSelector) {
    document.querySelectorAll(quickChipsSelector).forEach((btn) => {
      btn.onclick = () => sendNow(btn.dataset.msg || btn.textContent);
    });
  }
}
