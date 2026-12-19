# customer-intros

The page where an Alloy Partners portfolio-company CEO reviews the people the Alloy team could introduce them to,
marks each one Keep or Cut (with an optional note), and submits.

This repo is public on purpose and holds **no data**: only the page. Names, titles, organizations and the "why"
lines load from Supabase after the CEO signs in by magic link, and row-level security limits each CEO to their own
company. The Supabase URL and publishable key in `config.js` are designed to be public; the secret key never lives
here. Data is published from the private `Alloy-Partners/customer-network` repo.

No tracking, no analytics. The only outside scripts are a pinned supabase-js (with a subresource-integrity hash) and
Google Fonts.

Checks: `node tests/page_check.mjs` (Playwright, local server, stubbed Supabase client; needs `playwright` resolvable
from this folder or a parent).
