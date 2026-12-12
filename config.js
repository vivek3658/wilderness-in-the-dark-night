// Single source of truth for game branding & default config.
// For Vercel deployment, prefer setting SUPABASE_URL and SUPABASE_ANON_KEY
// as Vercel Environment Variables (served via /api/config).
window.APP_CONFIG = {
  GAME_NAME: 'WILDERNESS IN THE DARK NIGHT',
  TAGLINE: 'COINS · VAULTS · VANGUARD · OVERWATCH',
  SUPABASE_URL: '',
  SUPABASE_ANON_KEY: '',
  COIN_INTERVAL_SEC: 120,
  VANGUARD_COINS: 3,
  GATE_DURATION_SEC: 30,
  FINAL_HOPE_PCT: 0.20,
  PICKUP_RADIUS_M: 14,
  STEAL_RADIUS_M: 12,
  BOUNDARY_MIST_M: 10
};
