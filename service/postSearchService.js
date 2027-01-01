import Post from "../models/postSchema.js";
import User from "../models/userSchema.js";
import { POST_STATUS, POST_TYPE } from "../config/constants.js";
import { cityCondition, distanceKm, withinRadius } from "../config/places.js";
import { buildFieldsSearch, buildSearchRegex, splitSearchTerms } from "../utils/search.js";

export const LISTING_FILTERS = ["all", "urgent", "trending", "nearby", "premium", "offers"];
export const LISTING_SORTS = ["recent", "nearest"];
export const DEFAULT_RADIUS_KM = 10;
export const MAX_RADIUS_KM = 100;

const PREMIUM_MIN_BUDGET = 5000;
const URGENT_WINDOW_MS = 72 * 60 * 60 * 1000;
const URGENT_TEXT = /\burgent/i;
const URGENT_TIMELINE = /^\s*(today|tomorrow|asap|immediately|urgent)/i;

// Older posts store free-form labels ("Tech & IT"), newer ones store slugs.
const CATEGORY_PATTERNS = {
  home_services: /^home[\s_-]*(services?|&|and)/i,
  repairs: /repair|electrical|plumbing/i,
  technology: /^tech/i,
  cleaning: /^clean/i,
  delivery: /delivery|logistics/i,
  moving: /^moving|shifting/i,
  education: /^education|tutor/i,
  design: /^design/i,
  business: /^business|marketing|finance|accounting|legal/i,
  personal: /^personal/i,
};
export const CATEGORY_VALUES = [...Object.keys(CATEGORY_PATTERNS), "other"];

const categoryCondition = (category) =>
  category === "other"
    ? { $nor: Object.values(CATEGORY_PATTERNS).map((pattern) => ({ category: pattern })) }
    : { category: CATEGORY_PATTERNS[category] };

/** The single definition of a publicly visible listing. */
export const visibleListings = (now = new Date()) => ({
  status: { $in: [POST_STATUS.LIVE, POST_STATUS.IN_PROGRESS] },
  expiresAt: { $gt: now },
});

// Budgets are free text ("₹5,000 – ₹10,000", "10k"), so compare the largest amount mentioned.
const premiumCondition = {
  $expr: {
    $gte: [
      {
        $max: {
          $map: {
            input: {
              $regexFindAll: {
                input: {
                  $replaceAll: {
                    input: { $toLower: { $ifNull: ["$budget", ""] } },
                    find: ",",
                    replacement: "",
                  },
                },
                regex: "(\\d+(?:\\.\\d+)?)\\s*(k\\b|lakhs?\\b)?",
              },
            },
            as: "amount",
            in: {
              $multiply: [
                { $toDouble: { $arrayElemAt: ["$$amount.captures", 0] } },
                {
                  $switch: {
                    branches: [
                      { case: { $eq: [{ $arrayElemAt: ["$$amount.captures", 1] }, "k"] }, then: 1000 },
                      {
                        case: { $in: [{ $arrayElemAt: ["$$amount.captures", 1] }, ["lakh", "lakhs"]] },
                        then: 100000,
                      },
                    ],
                    default: 1,
                  },
                },
              ],
            },
          },
        },
      },
      PREMIUM_MIN_BUDGET,
    ],
  },
};

const filterCondition = (filter, now) => {
  switch (filter) {
    case "urgent":
      return {
        createdAt: { $gte: new Date(now.getTime() - URGENT_WINDOW_MS) },
        $or: [
          { title: URGENT_TEXT },
          { description: URGENT_TEXT },
          { timeline: URGENT_TIMELINE },
        ],
      };
    case "trending":
      return { responsesCount: { $gte: 1 } };
    case "premium":
      return premiumCondition;
    case "offers":
      return { type: POST_TYPE.OFFER_HELP };
    default:
      return null;
  }
};

const textConditions = (q) =>
  Promise.all(
    splitSearchTerms(q).map(async (term) => {
      const regex = buildSearchRegex(term);
      const authors = await User.find({ name: regex }).select("_id").limit(200).lean();
      return {
        $or: [
          ...buildFieldsSearch(regex),
          { author: { $in: authors.map((author) => author._id) } },
        ],
      };
    }),
  );

const isUrgent = (post, now) =>
  now.getTime() - new Date(post.createdAt).getTime() <= URGENT_WINDOW_MS &&
  (URGENT_TEXT.test(post.title) ||
    URGENT_TEXT.test(post.description) ||
    URGENT_TIMELINE.test(post.timeline ?? ""));

export const describeListing = (post, origin = null, now = new Date()) => ({
  ...post,
  isUrgent: isUrgent(post, now),
  ...(origin && post.location?.coordinates?.length === 2
    ? { distanceKm: Number(distanceKm(origin, post.location.coordinates).toFixed(1)) }
    : {}),
});

export async function searchListings({
  q = "",
  filter = "all",
  category,
  city,
  origin = null,
  radiusKm = DEFAULT_RADIUS_KM,
  sort,
  exclude = {},
  skip = 0,
  limit = 20,
}) {
  const now = new Date();
  const and = [visibleListings(now), exclude, ...(await textConditions(q))];
  if (category) and.push(categoryCondition(category));
  if (city) and.push(cityCondition(city));
  if (origin) and.push({ location: withinRadius(origin, radiusKm) });

  const queryFor = (name) => {
    const condition = filterCondition(name, now);
    return { $and: condition ? [...and, condition] : and };
  };
  const query = queryFor(filter);

  const load = (match) =>
    Post.find(match).populate("author", "name avatar rating trustscore role");

  const loadPage = async () => {
    if (origin && sort !== "recent") {
      const located = await Post.find(query).select("location createdAt").lean();
      const ids = located
        .map((post) => ({ ...post, km: distanceKm(origin, post.location.coordinates) }))
        .sort((a, b) => a.km - b.km || b.createdAt - a.createdAt)
        .slice(skip, skip + limit)
        .map((post) => String(post._id));
      const posts = await load({ _id: { $in: ids } }).lean();
      return posts.sort((a, b) => ids.indexOf(String(a._id)) - ids.indexOf(String(b._id)));
    }
    return load(query)
      .sort(
        filter === "trending"
          ? { responsesCount: -1, createdAt: -1, _id: -1 }
          : { createdAt: -1, _id: -1 },
      )
      .skip(skip)
      .limit(limit)
      .lean();
  };

  const countNames = ["all", "urgent", "trending", "premium", "offers"];
  const [posts, total, counts] = await Promise.all([
    loadPage(),
    Post.countDocuments(query),
    skip === 0
      ? Promise.all(countNames.map((name) => Post.countDocuments(queryFor(name))))
      : null,
  ]);

  return {
    posts: posts.map((post) => describeListing(post, origin, now)),
    total,
    hasMore: skip + posts.length < total,
    counts: counts
      ? Object.fromEntries(countNames.map((name, index) => [name, counts[index]]))
      : undefined,
  };
}