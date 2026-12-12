# WILDERNESS IN THE DARK NIGHT

Real-time nighttime GPS survival, coin-heist & extraction game for `3–20` friends (configurable up to `50/100`), designed for **Vercel + Supabase** (1-click deploy) with a built-in **Offline Practice Mode** to test locally right away.

---

## Quick Setup (Vercel + Supabase — 3 Minutes)

1. **Create a Free Supabase Project** at [supabase.com](https://supabase.com):
   * Open **SQL Editor** → paste and run `supabase_setup.sql`.
   * Open **Authentication → Providers → Email** → toggle **Confirm email = OFF** (instant signup with just Name + Email + Password, no email verification needed!).
   * Copy your **Project URL** (`SUPABASE_URL`) and **Anon Public Key** (`SUPABASE_ANON_KEY`) from **Project Settings → API**.
2. **Deploy to Vercel:**
   * Upload/push this folder to Vercel (`vercel` CLI or GitHub import).
   * Add two Environment Variables in Vercel:
     * `SUPABASE_URL`
     * `SUPABASE_ANON_KEY`
   * Redeploy once—done!

---

## Local Testing (Right Now on PC/Phone)

```bash
node server.js
```
Open `http://localhost:3000` in your browser. Even before connecting Supabase, you can test the **Full-Screen GBA + Real Dark Map UI**, **Avatar Upload**, **Lobby Invite Code**, **Pocket vs. Vault Coins**, **30s Exit Gates**, **Overwatch Commander**, **Final 20% Last-Hope Gates**, and **Downloadable PNG Victory Certificate**.
