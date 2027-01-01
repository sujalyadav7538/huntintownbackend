export const MAX_SEARCH_LENGTH = 100;
const MAX_SEARCH_TERMS = 6;
const STOP_WORDS = new Set(["a", "an", "and", "at", "for", "in", "near", "of", "the", "to"]);

export const parseSearchTerm = (value) =>
  typeof value === "string" ? value.trim().slice(0, MAX_SEARCH_LENGTH) : "";

/** "tutor in Ghaziabad" -> ["tutor", "Ghaziabad"], so words may match different fields. */
export const splitSearchTerms = (value) => {
  const words = [...new Set(value.split(/[\s,]+/).filter(Boolean))];
  const terms = words.filter((word) => !STOP_WORDS.has(word.toLowerCase()));
  return (terms.length ? terms : words).slice(0, MAX_SEARCH_TERMS);
};

// User input is escaped so it is matched literally and cannot inject regex (ReDoS).
export const buildSearchRegex = (term) =>
  new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");

export const POST_SEARCH_FIELDS = ["title", "description", "category", "address"];

export const buildFieldsSearch = (regex, fields = POST_SEARCH_FIELDS) =>
  fields.map((field) => ({ [field]: regex }));