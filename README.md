# WILDERNESS IN THE DARK NIGHT

Real-time nighttime 3D GPS survival, coin-heist & extraction PWA for `2–20` friends (configurable up to `50/100`), built for **Vercel + Supabase Realtime**.

---

## Quick Production Setup (2 Minutes)

1. **Supabase SQL Setup (1 Paste):**
   * Create a free project at [supabase.com](https://supabase.com).
   * Open **SQL Editor → New query**, paste **[supabase_setup.sql](file:///C:/Users/vivek/Desktop/wilderness-in-the-dark-night/supabase_setup.sql)**, and click **Run**.
   * *(No email verification or Auth rate-limit headaches—accounts use `pgcrypto` directly.)*
2. **Deploy to Vercel:**
   * Import this repo on [vercel.com](https://vercel.com).
   * Add two Environment Variables from Supabase **Project Settings → API Keys**:
     * `SUPABASE_URL` (`https://<your-project-id>.supabase.co` — without `/rest/v1/`)
     * `SUPABASE_ANON_KEY` (your `anon public` / `Publishable` key — never the `service_role` secret key)
   * Redeploy once and install via Chrome (`Install App`) for full-screen standalone play without the URL bar.

---

## Local Development & Verification

```bash
npm test      # Runs unit, PWA, serverless & live HTTP integration tests
npm run local # Starts local server at http://localhost:3000
```
