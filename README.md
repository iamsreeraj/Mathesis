# Mathesis Hub

**Your journey. Your knowledge. Your progress.**

Mathesis Hub is a multi-user learning organizer built with Flask, Supabase Auth and PostgreSQL, plain HTML/CSS/JavaScript, and Render.

## Current foundation

- Invitation-only sign-in with Supabase Auth, sign-out, and password reset email requests.
- Dark, responsive dashboard with live learning path, topic, and study-session summaries.
- Learning paths can be listed, created, edited, and deleted from the My Learning panel.
- Paths can be organized into subjects and topics, with topic status tracking.
- Profile settings can update the user's display name and timezone.
- Study sessions use an explicit start/stop timer and are summarized on the dashboard.
- Daily journal entries can be linked to learning paths and subjects.
- Analytics summarize recent study time, compare ongoing and completed topics, list topic names by status, and show recent completed sessions and path progress with Chart.js.
- Flask validates every protected request by sending the access token to Supabase Auth's `/auth/v1/user` endpoint.
- The server sends the same user access token to Supabase PostgREST. PostgreSQL RLS policies and ownership-aware foreign keys keep each user's data separate.
- Initial SQL migration creates profiles, learning paths, subjects, topics, journal entries, and study sessions.

## Architecture and request flow

1. The browser loads the public application shell and initializes the Supabase browser client using the project's public publishable (or legacy anon) key.
2. A learner signs in through Supabase Auth. Supabase handles credentials, password hashing, session refresh, and reset emails; Mathesis Hub never handles or stores passwords.
3. The browser sends its short-lived access token as `Authorization: Bearer …` when requesting protected Flask endpoints.
4. Flask validates the token with Supabase Auth `/auth/v1/user`; it does not trust a decoded token or a user ID supplied by the browser.
5. Flask queries Supabase PostgREST with that same token and the public project key. PostgreSQL evaluates `auth.uid()` against RLS policies on every query. No service-role key is used.

The current auth is invitation-only by project configuration. In Supabase Dashboard, disable public sign-ups under **Authentication → Settings → User Signups** and invite users through the dashboard. Set the site's URL and allowed redirect URL to the deployed app URL so password-reset links return to the app.

## Local setup

1. Create a Supabase project and copy its project URL and publishable key (or anon key).
2. Apply `supabase/migrations/202611270001_initial_schema.sql` in the Supabase SQL Editor. Also apply `supabase/migrations/202611280001_active_study_session_guard.sql` to enforce one running timer per user.
3. Copy `.env.example` to `.env`, fill in `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and a long random `FLASK_SECRET_KEY`.
4. Create and activate a Python virtual environment, then install dependencies:

   ```powershell
   py -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install -r requirements.txt
   flask --app app:create_app run --debug
   ```

5. Open `http://127.0.0.1:5000`. Invite a test user from the Supabase dashboard before signing in.

Never put a Supabase service-role or secret key in `.env` for this app or in browser code. The app needs only the public key and the authenticated learner's token.

## Deploying on Render

Create a Blueprint from this repository using `render.yaml`; it specifies Render's free web-service plan. Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` in the Render service environment; Render generates `FLASK_SECRET_KEY`. After the first deploy, add the Render URL to Supabase Auth's site URL and allowed redirect URLs. The browser uses the deployed site's own address for password-reset redirects.

## Development plan

1. **Foundation:** Flask factory, environment setup, invitation-only auth entry, protected dashboard API, baseline schema and RLS.
2. **Learning paths:** validated CRUD endpoints and UI using the existing ownership model.
3. **Learning organization and profile:** paths, subjects, topics, topic status updates, and basic profile settings.
4. **Journal and study sessions:** date-aware entries and explicit session timing, with weekly aggregation.
5. **Analytics:** study time, topic completion, and path progress charts. Continue with settings refinements and production hardening.

Keep all work within this one application and schema; each step adds to the existing architecture.
