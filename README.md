# customer-intros

The page where an Alloy Partners portfolio-company CEO reviews the people the Alloy team could introduce them to,
marks each one Keep or Cut (with an optional note), and submits. Batches from the connector model show org cards
instead: sorted Strong / Good / Possible, filterable by customer type, each with who we'd ask for, how we'd get
there, the rationale with sources, and the note we'd send, and four choices (Ask, Already talking, Skip, Don't
contact). Rich text is built as DOM text nodes; only strict http(s) links become anchors.

`check/` is the Relationship Check: an Alloy teammate signs in with their Alloy email and rates how well they know
each of their connections (Close / Know / Met / Don't know / Private, optional note). It saves as they go; they see only
their own rows. A card on the page lets the teammate turn on (or off) an opt-in scan of who they've emailed (headers
only, healthcare addresses only); rows found that way are marked "From your email", and a read-only line such as
"You've emailed 14 times, last in Oct 2026" can show under a person. Neither ever sets a rating.

This repo is public on purpose and holds **no data**: only the page. Names, titles, organizations and the "why"
lines load from Supabase after the CEO signs in by magic link, and row-level security limits each CEO to their own
company. The Supabase URL and publishable key in `config.js` are designed to be public; the secret key never lives
here. Data is published from the private `Alloy-Partners/customer-network` repo.

No tracking, no analytics. The only outside scripts are a pinned supabase-js (with a subresource-integrity hash) and
Google Fonts.

Checks: `node tests/page_check.mjs` and `node tests/check_page_check.mjs` (Playwright, local server, stubbed Supabase client; needs `playwright` resolvable
from this folder or a parent).
