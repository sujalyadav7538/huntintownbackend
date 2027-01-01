import { CITIES, parseCoordinates } from "../config/places.js";
import { reverseGeoCode } from "../utils/geoCode.js";
import { parseSearchTerm } from "../utils/search.js";

const MAX_RESULTS = 6;
const CACHE_LIMIT = 500;
const UPSTREAM_CALLS_PER_MINUTE = 100;

const cache = new Map();
let windowStart = 0;
let callsInWindow = 0;

// These routes are public, so cap the metered geocoder rather than let anyone drain the quota.
const canCallUpstream = () => {
  const now = Date.now();
  if (now - windowStart > 60_000) {
    windowStart = now;
    callsInWindow = 0;
  }
  return ++callsInWindow <= UPSTREAM_CALLS_PER_MINUTE;
};

const remember = (key, value) => {
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(key, value);
  return value;
};

const lookupPlaces = async (text) => {
  const key = `search:${text.toLowerCase()}`;
  if (cache.has(key)) return cache.get(key);
  if (!process.env.GEOAPIFY_API_KEY || !canCallUpstream()) return [];

  try {
    const params = new URLSearchParams({
      text,
      limit: "5",
      filter: "countrycode:in",
      bias: "proximity:77.209,28.6139",
      apiKey: process.env.GEOAPIFY_API_KEY,
    });
    const response = await fetch(
      `https://api.geoapify.com/v1/geocode/autocomplete?${params}`,
      { signal: AbortSignal.timeout(5000) },
    );
    if (!response.ok) return [];
    const data = await response.json();
    return remember(
      key,
      (data.features ?? []).map(({ properties }) => ({
        label: properties.formatted.replace(/,\s*India$/, ""),
        lat: properties.lat,
        lng: properties.lon,
      })),
    );
  } catch {
    return [];
  }
};

/** GET /api/location/search?q= — place suggestions for location-based search */
export const searchPlaces = async (req, res) => {
  const q = parseSearchTerm(req.query.q);
  const cities = CITIES.filter(
    (city) => !q || city.name.toLowerCase().includes(q.toLowerCase()) || city.pattern.test(q),
  ).map((city) => ({ label: city.name, lat: city.center[1], lng: city.center[0] }));

  const places = q.length >= 3 ? await lookupPlaces(q) : [];
  const seen = new Set();
  const results = [...cities, ...places].filter(({ label }) => {
    const key = label.toLowerCase();
    return seen.has(key) ? false : seen.add(key);
  });

  return res.json({ success: true, places: results.slice(0, q ? MAX_RESULTS : CITIES.length) });
};

/** GET /api/location/reverse?lat=&lng= — readable name for the visitor's position */
export const describePlace = async (req, res) => {
  const coordinates = parseCoordinates(req.query.lat, req.query.lng);
  if (!coordinates) {
    return res.status(400).json({ success: false, message: "Valid lat and lng are required" });
  }

  const rounded = coordinates.map((value) => Number(value.toFixed(3)));
  const key = `reverse:${rounded.join(",")}`;
  let label = cache.get(key) ?? null;
  if (!label && canCallUpstream()) {
    label = await reverseGeoCode(rounded);
    if (label) remember(key, label);
  }
  return res.json({ success: true, label });
};