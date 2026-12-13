// Night-Friendly Customizable Themes & UI Density Presets

export const NIGHT_THEMES = {
  obsidian: {
    id: 'obsidian',
    name: 'Obsidian Volt',
    desc: 'OLED Pure Dark + Volt Lime',
    vars: {
      '--bg': '#05070b',
      '--surface': '#0c1018',
      '--sheet': '#101521',
      '--tile': '#171d2b',
      '--volt': '#c6ff33',
      '--volt-glow': 'rgba(198, 255, 51, 0.22)',
      '--crimson': '#ff3b5c',
      '--crimson-soft': 'rgba(255, 59, 92, 0.16)'
    },
    accentHex: '#c6ff33',
    dangerHex: '#ff3b5c'
  },
  emerald: {
    id: 'emerald',
    name: 'Midnight Forest',
    desc: 'Night-Vision Emerald + Amber',
    vars: {
      '--bg': '#030806',
      '--surface': '#08130f',
      '--sheet': '#0c1a15',
      '--tile': '#13261f',
      '--volt': '#34f5a3',
      '--volt-glow': 'rgba(52, 245, 163, 0.22)',
      '--crimson': '#ff4d6d',
      '--crimson-soft': 'rgba(255, 77, 109, 0.16)'
    },
    accentHex: '#34f5a3',
    dangerHex: '#ff4d6d'
  },
  bloodmoon: {
    id: 'bloodmoon',
    name: 'Blood Moon',
    desc: 'Low-Glare Ember + Crimson',
    vars: {
      '--bg': '#090407',
      '--surface': '#14090e',
      '--sheet': '#1a0d13',
      '--tile': '#26141d',
      '--volt': '#ff9f43',
      '--volt-glow': 'rgba(255, 159, 67, 0.24)',
      '--crimson': '#ff2e55',
      '--crimson-soft': 'rgba(255, 46, 85, 0.2)'
    },
    accentHex: '#ff9f43',
    dangerHex: '#ff2e55'
  },
  cyber: {
    id: 'cyber',
    name: 'Cyber Indigo',
    desc: 'Deep Space Cyan + Violet',
    vars: {
      '--bg': '#05060f',
      '--surface': '#0c0f22',
      '--sheet': '#12162e',
      '--tile': '#1a2040',
      '--volt': '#38bdf8',
      '--volt-glow': 'rgba(56, 189, 248, 0.24)',
      '--crimson': '#f43f5e',
      '--crimson-soft': 'rgba(244, 63, 94, 0.18)'
    },
    accentHex: '#38bdf8',
    dangerHex: '#f43f5e'
  }
};

export const DEFAULT_UI_PREFS = {
  themeId: 'obsidian',
  nightDimmer: 'oled', // 'oled' | 'standard'
  cardLayout: 'arcade' // 'arcade' | 'compact'
};

export function applyThemeToDocument(prefs = DEFAULT_UI_PREFS) {
  if (typeof document === 'undefined') return NIGHT_THEMES.obsidian;
  const theme = NIGHT_THEMES[prefs.themeId] || NIGHT_THEMES.obsidian;
  const root = document.documentElement;
  for (const [k, v] of Object.entries(theme.vars)) {
    root.style.setProperty(k, v);
  }
  root.dataset.theme = theme.id;
  root.dataset.dimmer = prefs.nightDimmer === 'standard' ? 'standard' : 'oled';
  root.dataset.cardLayout = prefs.cardLayout === 'compact' ? 'compact' : 'arcade';
  return theme;
}
