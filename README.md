# Sarasota County CAD Dashboard

A live emergency incident dashboard pulling from the Sarasota County 911 Dispatch Reporting system. Incidents are displayed in real time with an interactive map, agency filters, and incident type filters. Designed for wall monitor display with a responsive layout that also works on mobile.

## What It Does

Fetches the public dispatch log from Sarasota County's 911 reporting site, parses the incident table, deduplicates multi-agency responses into single cards, and displays everything on an interactive dark-themed dashboard. The feed refreshes automatically every 60 seconds.

## Files

- `index.html` — The entire application. HTML, CSS, and JavaScript are contained in this single file.
- `worker.js` — A Cloudflare Worker that proxies the county dispatch site and the FHP feed (bypassing browser CORS restrictions) and looks up addresses with Sarasota County's GIS locator and the US Census geocoder. It needs no API keys. Must be deployed separately on Cloudflare Workers.

## Data Source

Incident data is pulled from the Sarasota County 911 Dispatch Reporting site at `dispatchreporting.scgov.net`. This is the county's own CAD (Computer Aided Dispatch) system and represents the most direct public source available — updated faster than third-party aggregators which receive a secondary feed from the same system.

Note: The county dispatch site covers fire and rescue incidents only. EMS and medical calls are handled through a separate system and are not published on the public feed.

### FHP Traffic Incidents

Florida Highway Patrol live traffic incidents come from the FLHSMV public CAD view (`trafficincidents.flhsmv.gov`) via its RSS feed (`CADrss.aspx`). The feed is statewide; the dashboard keeps only counties listed in `FHP_COUNTIES` (default `["SARASOTA"]`). FHP incidents include exact coordinates, so they are mapped without geocoding. They appear in the list and on the map with a gold 🚓 marker and can be isolated with the **FHP Traffic** filter.

### PulsePoint

PulsePoint (agency `16072`, Sarasota County) includes medical/EMS calls that the county dispatch site does not publish. PulsePoint's data API is protected by an AWS WAF bot challenge, so it is not scraped. Instead, the map panel embeds PulsePoint's own web app (`https://web.pulsepoint.org/?agencies=16072`), which has its own list and map views. The view switch offers **Map** and **Map + PulsePoint** (PulsePoint in its own column); the panel can render PulsePoint in dark colors (◐), reload it (↻) or open it in a new tab (↗). If a browser's privacy settings stop PulsePoint loading inside the page, the panel offers the new-tab link after 20 seconds. Merging PulsePoint incidents onto this dashboard's map would require an authorized data feed from PulsePoint or Sarasota County Fire.

## Architecture

```
index.html  →  Cloudflare Worker  →  dispatchreporting.scgov.net          (default / ?src=cad)
                                  →  trafficincidents.flhsmv.gov CADrss   (?src=fhp)
                                  →  Sarasota County GIS, then US Census  (?geocode=..., + KV cache)
index.html  →  <iframe> web.pulsepoint.org/?agencies=16072
```

The dashboard is a static HTML file hosted on GitHub Pages. It calls the Cloudflare Worker, which fetches the county dispatch page and FHP feed server-side. The dashboard parses them, deduplicates incidents, asks the worker to geocode addresses, and renders everything in the browser.

## Features

- Live incident feed refreshing every 60 seconds in the background — the map view, open popup, selected incident and list scroll position are kept across refreshes; refreshing pauses while the tab is hidden
- Feed health in the header, tracked separately for the county and FHP feeds:
  - **LIVE**: both feeds are current. **STALE**: one hasn't updated for 3 minutes
  - **NO COUNTY DATA** / **NO FHP DATA**: that feed hasn't updated for 10 minutes or never loaded. **OFFLINE**: both
  - The time shown is the older feed's. When a feed fails, its last good incidents stay on screen and a message says which feed it is and how old they are
  - A county page with no readable incidents counts as a failure, since the log always covers the past day or more. It usually means the county changed its page
  - If the county feed has never loaded, the counts show `--` instead of 0
- New incidents are flagged NEW for 5 minutes, with an optional sound alert (🔔 button)
- Cards show "Not mapped" when an incident has no exact location or its address could not be found
- Stats follow the selected agency
- Incident cards can be selected with the keyboard (Tab, then Enter or Space)
- Multi-agency deduplication — when multiple departments respond to the same call, a single incident card is shown with all responding agency tags displayed
- Interactive Leaflet map with geocoded incident markers, bounded to Sarasota and surrounding counties (Charlotte, Manatee, DeSoto, Hardee)
- FHP traffic incidents merged into the feed (sorted newest first with county incidents)
- PulsePoint panel (Map + PulsePoint view) embedding PulsePoint's Sarasota County feed, including medical calls
- Agency filters: All, North Port, Venice, FHP Traffic
- Incident type filters: All, Today, Fire, Marine, Traffic, Alarms
- Incidents that do not match a specific category appear in the All view
- Side-by-side layout on wide screens (map left, incidents right), stacked automatically on mobile
- Command center styling with Barlow Condensed, Rajdhani and Inter fonts, color-coded agency tags, and glowing stat numbers

## Incident Categories

| Filter | Matched Keywords |
|--------|-----------------|
| Fire | FIRE, BRUSH, EXPLOSION, STRUCTURE, SMOKE, HAZMAT, BURNING, ELECTRICAL |
| Marine | MARINE, WATER, BOAT, DROWNING, FLOOD, SWIFT WATER, SURF, DIVE, VESSEL |
| Traffic | TRAFFIC, CRASH, COLLISION, ACCIDENT, MVC |
| Alarms | ALARM, CARBON, MONOXIDE |
| Other | Anything not matched above — always visible in the All view |

## Geocoding

The worker's `?geocode=` endpoint looks up each address in this order and uses the first exact match in the southwest Florida region:

1. **Sarasota County GIS** (`ags3.scgov.net`): address points, then street ranges and intersections, with the town and then without it
2. **US Census geocoder**: a fallback, which also covers the Charlotte County side of Englewood

Both are public and need no key. Near matches and street-name-only matches are rejected, and so is an address that exists in two towns when the town doesn't settle it. If the county service is down, the worker goes straight to the Census. The Census sometimes refuses bursts of requests; those addresses show "Not mapped" and are tried again on the next refresh. Results are cached in the worker's KV namespace (matches for 90 days, misses for 1 day; failed lookups aren't cached) and in each viewer's browser. I-75 mile-marker locations (e.g. `205000 N I75`) use a built-in mile-marker table.

Incidents with only a bare street name (no number, no intersection) are listed but not mapped. Incidents that cannot be reliably located are also listed only, preventing incorrect marker placement. Both are labeled "Not mapped" on their cards (hover for the reason).

## Versioning

The footer shows the version and release date (e.g. `v2.1.1 // RELEASED SEP 30, 2026`), so you can confirm a wall display is running the latest build. When publishing a release, bump `APP_VERSION` and `APP_RELEASED` near the top of the script in `index.html`: patch (`2.1.1`) for small fixes, minor (`2.2.0`) for new features.

## Hosting on GitHub Pages

1. Push `index.html` to your repository.
2. Go to Settings > Pages.
3. Set the source to your main branch, root folder.
4. GitHub will publish the dashboard at `https://yourusername.github.io/your-repo-name`.

## Cloudflare Worker Setup

1. Go to `dash.cloudflare.com` and navigate to Workers & Pages.
2. Create a new Worker and name it `sarasota-cad-proxy`.
3. Paste the contents of `worker.js` into the editor and deploy.
4. Your Worker URL will be `https://sarasota-cad-proxy.your-username.workers.dev`.
5. In `index.html`, confirm the `WORKER_URL` variable matches your deployed Worker URL.
6. Recommended: under **Storage & Databases > KV**, create a namespace (e.g. `sarasota-geocache`), then under the Worker's **Settings > Bindings** bind it with the variable name `GEOCACHE`. Without it lookups still work, but repeat addresses are looked up again.
7. Optional: add a plain variable `ALLOWED_ORIGINS` set to your Pages origin (e.g. `https://yourusername.github.io`) so other sites can't use your worker from a browser.

With `wrangler.toml`, `npx wrangler deploy` does all of this. No secrets are needed. The worker shares each feed between viewers for 30 seconds, so the county isn't asked once per viewer.

The Cloudflare free tier allows 100,000 requests per day, which is well within range for a 60-second refresh cycle.

## Limitations

- The county dispatch site serves rendered HTML rather than a JSON API. Changes to the site layout could break the parser; the header then shows STALE, then NO COUNTY DATA.
- When an address can't be matched exactly within the region (for example, a misspelled street in the dispatch log), no marker is shown rather than an incorrect one.
- PulsePoint is embedded, not merged — its incidents are not on the dashboard's own map or in its counts.
- The county site typically shows the past 24 to 48 hours of incidents. Quieter agencies such as North Port may show no results if there have been no calls in that window.

## Credits

Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. The credit on the map is required and must stay visible. Address locations: Sarasota County GIS and the US Census Bureau.

## License

Copyright © 2026 RJLcode (https://github.com/RJLcode). All rights reserved.

This project is **proprietary and not open source**. No part of the source code, data, design, or documentation may be copied, modified, distributed, or used without explicit written permission. See [LICENSE](LICENSE) for the full terms.
