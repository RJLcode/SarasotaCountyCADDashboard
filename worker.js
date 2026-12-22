/*
 * Sarasota County CAD Dashboard — Cloudflare Worker
 * Copyright (c) 2026 RJLcode (https://github.com/RJLcode). All rights reserved.
 * Proprietary and confidential — NOT open source. No part of this source code,
 * data, design, or documentation may be copied, modified, distributed, or used
 * in any form without explicit written permission. See the LICENSE file.
 */

// CORS proxy + geocoder for the dashboard.
//   GET /                -> Sarasota County 911 dispatch log (HTML)
//   GET /?src=cad        -> same as above
//   GET /?src=fhp        -> Florida Highway Patrol live traffic incidents (statewide RSS)
//   GET /?geocode=<text> -> {"lat":..,"lng":..} or {"lat":null,"lng":null} (Sarasota region only)
//                           plus "retry":true when the backup service was busy, so the miss isn't final
//
// Addresses are looked up with Sarasota County's own GIS locator first, then the US Census geocoder.
// Both are public and need no key, and their results may be shown on any map.
//
// Settings (Worker > Settings > Variables and Secrets / Bindings):
//   GEOCACHE        (KV namespace binding, optional)  caches geocode results so repeat addresses aren't looked up again
//   ALLOWED_ORIGINS (variable, optional)              comma-separated origins allowed to use the worker from a browser,
//                                                     e.g. "https://rjlcode.github.io". Unset = any site.

const SOURCES = {
  cad: "https://dispatchreporting.scgov.net/",
  fhp: "https://trafficincidents.flhsmv.gov/SmartWebClient/CADrss.aspx",
};

// Sarasota County plus neighbors; results outside this box are treated as "not found"
const REGION = { minLat: 26.5, maxLat: 27.9, minLng: -82.9, maxLng: -81.6 };
const GEO_HIT_TTL  = 60 * 60 * 24 * 90; // 90 days
const GEO_MISS_TTL = 60 * 60 * 24;      // 1 day, in case the address becomes findable

const FEED_TTL = 30;           // seconds a feed is shared between viewers, so the county isn't asked once per viewer
const FEED_TIMEOUT_MS = 15000;
const GEO_TIMEOUT_MS = 8000;   // per lookup service

function allowedOrigins(env) {
  return (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
}

function corsHeaders(request, env) {
  const allowed = allowedOrigins(env);
  const origin = request.headers.get("Origin") || "";
  return {
    "Access-Control-Allow-Origin": !allowed.length ? "*" : allowed.includes(origin) ? origin : allowed[0],
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Vary": "Origin",
  };
}

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });
}

function inRegion(lat, lng) {
  return lat >= REGION.minLat && lat <= REGION.maxLat && lng >= REGION.minLng && lng <= REGION.maxLng;
}

// ----- Sarasota County GIS -----
const COUNTY_GIS = "https://ags3.scgov.net/agsfed/rest/services/Locators/";
// Only results that pin down an actual place: a street name alone would put a marker somewhere plausible but wrong
const PRECISE_TYPES = ["PointAddress", "StreetAddress", "StreetInt"];

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(GEO_TIMEOUT_MS) });
  if (!res.ok) throw new Error("HTTP " + res.status);
  // The Census firewall answers bursts from Cloudflare with a 200 "Request Rejected" page
  const data = await res.json().catch(() => { throw new Error("service busy"); });
  if (data.error) throw new Error(data.error.message || "lookup error");
  return data;
}

async function countyLookup(locator, text) {
  const data = await getJson(COUNTY_GIS + locator + "/GeocodeServer/findAddressCandidates?" + new URLSearchParams({
    SingleLine: text, outSR: "4326", outFields: "Addr_type", maxLocations: "5", f: "json",
  }));
  const hits = (data.candidates || [])
    .filter((c) => c.score >= 99 && PRECISE_TYPES.includes(c.attributes && c.attributes.Addr_type))
    .map((c) => ({ lat: c.location.y, lng: c.location.x }));
  return pickOne(hits);
}

// The same address can exist in two towns. Use a match only when every match is in the same spot (within ~400 m,
// which allows for both sides of a divided road).
function pickOne(hits) {
  if (!hits.length) return null;
  const [a] = hits;
  const together = hits.every((b) =>
    Math.hypot((a.lat - b.lat) * 111000, (a.lng - b.lng) * 111000 * Math.cos((a.lat * Math.PI) / 180)) < 400);
  return together && inRegion(a.lat, a.lng) ? a : null;
}

// ----- US Census -----
async function censusLookup(text) {
  const data = await getJson("https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?" + new URLSearchParams({
    address: text, benchmark: "Public_AR_Current", format: "json",
  }));
  return pickOne(data.result.addressMatches.map((m) => ({ lat: m.coordinates.y, lng: m.coordinates.x })));
}

// "9450 PIPER RD, Sarasota, FL" or "CLARK RD & SAWYER RD, Sarasota, FL" -> {lat,lng},
// {lat:null,lng:null}, or the same with retry:true if only the backup service failed. Throws if the county service failed
// and the backup didn't find the address either.
async function locate(q) {
  const parts = q.replace(/,\s*FL$/i, "").split(",").map((s) => s.trim());
  const street = parts[0], withCity = parts.join(", ");
  const steps = street.includes("&")
    ? [() => countyLookup("WebStreetLocator", withCity)]
    : [
        () => countyLookup("WebPointLocator", withCity),
        () => countyLookup("WebStreetLocator", withCity),
        // The city is a guess from the fire zone (county stations also cover parts of Venice), so try without it too
        () => countyLookup("WebPointLocator", street),
        () => countyLookup("WebStreetLocator", street),
      ];

  let countyError = null;
  try {
    for (const step of steps) {
      const found = await step();
      if (found) return found;
    }
  } catch (err) {
    countyError = err; // the county service is down: go straight to the Census rather than wait on it again
  }
  try {
    const found = await censusLookup(q); // also covers the Charlotte County side of Englewood
    if (found) return found;
  } catch (err) {
    if (!countyError) return { lat: null, lng: null, retry: true };
  }
  if (countyError) throw new Error("address lookup failed: " + countyError.message);
  return { lat: null, lng: null };
}

async function geocode(request, env, rawQuery) {
  const allowed = allowedOrigins(env);
  if (allowed.length && !allowed.includes(request.headers.get("Origin") || "")) return json({ error: "origin not allowed" }, 403);

  const q = rawQuery.replace(/\s+/g, " ").trim();
  if (q.length < 4 || q.length > 200) return json({ error: "bad query" }, 400);

  // "geo3:" = cache generation from the county/Census lookups (bump to discard older entries)
  const cacheKey = "geo3:" + q.toUpperCase();
  if (env.GEOCACHE) {
    const hit = await env.GEOCACHE.get(cacheKey, "json");
    if (hit) return json(hit, 200, { "X-Geo-Cache": "HIT" });
  }

  const result = await locate(q);
  if (result.retry) return json(result);

  if (env.GEOCACHE) {
    await env.GEOCACHE.put(cacheKey, JSON.stringify(result), {
      expirationTtl: result.lat === null ? GEO_MISS_TTL : GEO_HIT_TTL,
    });
  }
  return json(result, 200, { "X-Geo-Cache": "MISS" });
}

async function feed(src, ctx) {
  const cache = caches.default;
  const key = new Request("https://feeds.cache/sarasota/" + src);
  const hit = await cache.match(key);
  if (hit) return new Response(hit.body, hit);

  const res = await fetch(SOURCES[src], {
    headers: { "User-Agent": "Mozilla/5.0 (SarasotaCountyCADDashboard)" },
    signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
  });
  const headers = { "Content-Type": res.headers.get("Content-Type") || "text/plain; charset=utf-8" };
  const body = await res.text();
  if (res.ok) {
    ctx.waitUntil(cache.put(key, new Response(body, { headers: { ...headers, "Cache-Control": "public, max-age=" + FEED_TTL } })));
  }
  return new Response(body, { status: res.status, headers });
}

async function handle(request, env, ctx) {
  const params = new URL(request.url).searchParams;
  if (request.method !== "GET") return json({ error: "method not allowed" }, 405);

  if (params.has("geocode")) {
    try {
      return await geocode(request, env, params.get("geocode") || "");
    } catch (err) {
      return json({ error: err.message }, 502);
    }
  }

  const src = params.get("src") || "cad";
  if (!Object.hasOwn(SOURCES, src)) return new Response("Unknown source", { status: 400 });
  try {
    return await feed(src, ctx);
  } catch (err) {
    return new Response("Upstream error: " + err.message, { status: 502 });
  }
}

export default {
  async fetch(request, env, ctx) {
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    const res = await handle(request, env, ctx);
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    // The browser always asks the worker again; only the worker's own copy is shared
    headers.set("Cache-Control", "no-store");
    return new Response(res.body, { status: res.status, headers });
  },
};
