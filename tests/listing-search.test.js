import test from "node:test";
import assert from "node:assert/strict";
import { cityNameFor, distanceKm, findCity, parseCoordinates } from "../config/places.js";
import { splitSearchTerms } from "../utils/search.js";
import { maxExpiryDays } from "../utils/postExpiry.js";
import { describeListing } from "../service/postSearchService.js";
import { searchPosts } from "../controllers/postController.js";

const hoursAgo = (hours) => new Date(Date.now() - hours * 60 * 60 * 1000);

test("cities resolve by name first, then by position", () => {
  assert.equal(cityNameFor({ address: "Pari Chowk, Greater Noida" }), "Greater Noida");
  assert.equal(cityNameFor({ address: "Sector 62, Noida" }), "Noida");
  assert.equal(cityNameFor({ address: "Cyber City, Gurgaon" }), "Gurugram");
  assert.equal(cityNameFor({ address: "Near the temple", location: { coordinates: [77.45, 28.67] } }), "Ghaziabad");
  assert.equal(cityNameFor({ address: "MG Road", location: { coordinates: [72.87, 19.07] } }), "");
  assert.equal(findCity("noida").pattern.test("Greater Noida"), false);
});

test("coordinates reject blanks and out-of-range values", () => {
  assert.deepEqual(parseCoordinates("28.6", "77.2"), [77.2, 28.6]);
  assert.equal(parseCoordinates("", ""), null);
  assert.equal(parseCoordinates("91", "77"), null);
  assert.equal(parseCoordinates(undefined, "77"), null);
  assert.ok(Math.abs(distanceKm([77.209, 28.6139], [77.391, 28.5355]) - 19.8) < 0.5);
});

test("search phrases split into terms without filler words", () => {
  assert.deepEqual(splitSearchTerms("tutor in Ghaziabad"), ["tutor", "Ghaziabad"]);
  assert.deepEqual(splitSearchTerms("in"), ["in"]);
});

test("posts cannot outlive the timeline their author chose", () => {
  assert.equal(maxExpiryDays("Today before 6 PM"), 1);
  assert.equal(maxExpiryDays("This Week"), 7);
  assert.equal(maxExpiryDays("Flexible"), 30);
});

test("the urgent flag lapses after three days", () => {
  const urgent = { title: "URGENT repair", description: "", timeline: "Flexible" };
  assert.equal(describeListing({ ...urgent, createdAt: hoursAgo(10) }).isUrgent, true);
  assert.equal(describeListing({ ...urgent, createdAt: hoursAgo(80) }).isUrgent, false);
});

test("search rejects unknown filters, categories, cities and location-less nearby", async () => {
  for (const query of [
    { filter: "nope" },
    { category: "nope" },
    { city: "atlantis" },
    { sort: "nope" },
    { filter: "nearby" },
  ]) {
    const res = {
      status(code) { this.code = code; return this; },
      json(body) { this.body = body; return this; },
    };
    await searchPosts({ query }, res, (error) => { throw error; });
    assert.equal(res.code, 400, JSON.stringify(query));
  }
});