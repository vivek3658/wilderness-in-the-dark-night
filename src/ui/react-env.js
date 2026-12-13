// Inbuilt React 18 + HTM runtime (zero build step, served directly by single server)
import React, { useState, useEffect, useRef, useMemo } from 'https://esm.sh/react@18.3.1';
import { createRoot } from 'https://esm.sh/react-dom@18.3.1/client';
import htm from 'https://esm.sh/htm@3.1.1';
import { store, subscribeStore } from '../state/store.js';

export const html = htm.bind(React.createElement);
export { React, useState, useEffect, useRef, useMemo, createRoot };

export function useStore() {
  const [, setTick] = useState(store.version);
  useEffect(() => subscribeStore((v) => setTick(v)), []);
  return store;
}

export function RawSvg({ svg, className = '' }) {
  return html`<span className=${className} dangerouslySetInnerHTML=${{ __html: svg || '' }} style=${{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }} />`;
}
