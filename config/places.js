import { GEO_TYPE } from "./constants.js";

export const EARTH_RADIUS_KM = 6378.1;

// Launch cities. Keep slugs in sync with frontend/scripts/places.mjs.
// Order matters: "Greater Noida" must be tested before "Noida".
export const CITIES = [
  { slug: "greater-noida", name: "Greater Noida", pattern: /greater\s*noida/i, center: [77.504, 28.4744], radiusKm: 10 },
  { slug: "noida", name: "Noida", pattern: /(?<!greater )(?<!greater)\bnoida\b/i, center: [77.391, 28.5355], radiusKm: 10 },
  { slug: "ghaziabad", name: "Ghaziabad", pattern: /ghaziabad/i, center: [77.4538, 28.6692], radiusKm: 10 },
  { slug: "gurugram", name: "Gurugram", pattern: /gurugram|gurgaon/i, center: [77.0266, 28.4595], radiusKm: 15 },
  { slug: "faridabad", name: "Faridabad", pattern: /faridabad/i, center: [77.3178, 28.4089], radiusKm: 12 },
  { slug: "meerut", name: "Meerut", pattern: /meerut/i, center: [77.7064, 28.9845], radiusKm: 15 },
  { slug: "delhi", name: "Delhi", pattern: /\bdelhi\b/i, center: [77.209, 28.6139], radiusKm: 20 },
];

const ANY_CITY = new RegExp(CITIES.map((city) => city.pattern.source).join("|"), "i");

export const findCity = (slug) => CITIES.find((city) => city.slug === slug);

export const parseCoordinates = (lat, lng) => {
  if (lat === undefined || lng === undefined || lat === "" || lng === "") return null;
  const latitude = Number(lat);
  const longitude = Number(lng);
  const valid =
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180;
  return valid ? [longitude, latitude] : null;
};

export const withinRadius = (center, radiusKm) => ({
  $geoWithin: { $centerSphere: [center, radiusKm / EARTH_RADIUS_KM] },
});

/** Matches documents that name the city, or sit inside it without naming another city. */
export const cityCondition = (city) => ({
  $or: [
    { address: city.pattern },
    {
      "location.type": GEO_TYPE.POINT,
      location: withinRadius(city.center, city.radiusKm),
      address: { $not: ANY_CITY },
    },
  ],
});

export const distanceKm = ([lng1, lat1], [lng2, lat2]) => {
  const rad = (value) => (value * Math.PI) / 180;
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
};

/** City name for public display, so exact addresses are not exposed. */
export const cityNameFor = ({ address = "", location } = {}) => {
  const named = CITIES.find((city) => city.pattern.test(address));
  if (named) return named.name;
  const coordinates = location?.coordinates;
  if (coordinates?.length !== 2) return "";
  return (
    CITIES.map((city) => ({ city, km: distanceKm(city.center, coordinates) }))
      .filter(({ city, km }) => km <= city.radiusKm)
      .sort((a, b) => a.km - b.km)[0]?.city.name ?? ""
  );
};