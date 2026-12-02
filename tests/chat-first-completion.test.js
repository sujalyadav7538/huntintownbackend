import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import Post from "../models/postSchema.js";
import Response from "../models/responseSchema.js";
import Conversation from "../models/conversationSchema.js";
import Rating from "../models/ratingSchema.js";
import Metric from "../models/userMetricSchema.js";
import User from "../models/userSchema.js";
import UserBadge from "../models/userBadgeSchema.js";
process.env.REDIS_URL = "";
const { markPostCompleted, updatePost } = await import("../controllers/postController.js");
const { getPostHelpers, getReviewStatus, rateUser, reviewOwner } = await import("../controllers/ratingController.js");

const postId = "507f1f77bcf86cd799439001";
const ownerId = "507f1f77bcf86cd799439002";
const helper1 = "507f1f77bcf86cd799439003";
const helper2 = "507f1f77bcf86cd799439004";
const response1 = "507f1f77bcf86cd799439005";
const response2 = "507f1f77bcf86cd799439006";
const otherId = "507f1f77bcf86cd799439007";
const next = (error) => { throw error; };

function res() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function sessionMock(t) {
  let active = false;
  const session = {
    committed: 0,
    aborted: 0,
    ended: 0,
    startTransaction() { active = true; },
    async commitTransaction() { active = false; this.committed++; },
    async abortTransaction() { active = false; this.aborted++; },
    inTransaction() { return active; },
    endSession() { this.ended++; },
  };
  t.mock.method(mongoose, "startSession", async () => session);
  return session;
}

function completionSetup(t, { status = "live", selection, responses = [] } = {}) {
  const session = sessionMock(t);
  const metrics = new Map();
  const post = {
    _id: postId, author: ownerId, status,
    ...(selection === undefined ? {} : { completedResponseIds: selection }),
    async save() {},
    async populate() {},
  };
  const conversations = responses.map((response) => ({
    post: postId, hunter: ownerId, responseId: response._id, helper: response.respondedBy,
  }));
  t.mock.method(Post, "findById", () => ({ session: async () => post }));
  t.mock.method(Conversation, "find", (query) => ({
    session: async () => conversations.filter((item) => query.responseId.$in.includes(item.responseId)),
  }));
  t.mock.method(Response, "find", (query) => ({
    session: async () => responses.filter((item) => query._id.$in.includes(item._id)),
  }));
  t.mock.method(Metric, "findOneAndUpdate", async ({ userId }) => {
    const key = String(userId);
    if (!metrics.has(key)) metrics.set(key, new Metric({ userId }));
    return metrics.get(key);
  });
  t.mock.method(Metric, "findOne", ({ userId }) => ({
    session: async () => metrics.get(String(userId)),
  }));
  t.mock.method(Metric.prototype, "save", async function () { return this; });
  t.mock.method(User, "findByIdAndUpdate", async () => null);
  t.mock.method(UserBadge, "findOne", () => ({
    session: async () => ({ badges: [], async save() {} }),
  }));
  return { session, post, metrics, conversations };
}

const makeResponse = (id, helper, status = "pending") => ({
  _id: id, respondedBy: helper, status, async save() {},
});
const complete = async (ids, userId = ownerId) => {
  const result = res();
  await markPostCompleted({ params: { id: postId }, body: { responseIds: ids }, user: { _id: userId } }, result, next);
  return result;
};

test("legacy posts have no selection while an explicit empty selection stays distinct", () => {
  assert.equal(Post.hydrate({ _id: postId }).completedResponseIds, undefined);
  assert.deepEqual(Array.from(Post.hydrate({ _id: postId, completedResponseIds: [] }).completedResponseIds), []);
});

test("completion credits each selected helper without changing acceptance metrics", async (t) => {
  const first = makeResponse(response1, helper1);
  const second = makeResponse(response2, helper2, "accepted");
  const { post, metrics, session } = completionSetup(t, { responses: [first, second] });
  const historicalMetric = new Metric({ userId: helper1 });
  historicalMetric.helperMetrics.responsesSubmitted = 10;
  historicalMetric.helperMetrics.responsesAccepted = 10;
  historicalMetric.helperMetrics.completedResponses = 7;
  historicalMetric.helperMetrics.completionScore = 70;
  metrics.set(helper1, historicalMetric);
  const result = await complete([response1, response2]);
  assert.equal(result.statusCode, 200);
  assert.equal(post.status, "completed");
  assert.deepEqual(post.completedResponseIds, [response1, response2]);
  assert.equal(first.status, "completed");
  assert.equal(second.status, "completed");
  assert.ok(first.completedAt instanceof Date);
  assert.equal(metrics.get(helper1).helperMetrics.chatCompletedResponses, 1);
  assert.equal(metrics.get(helper1).helperMetrics.completedResponses, 7);
  assert.equal(metrics.get(helper1).helperMetrics.completionScore, 70);
  assert.equal(metrics.get(helper2).helperMetrics.completedResponses, 1);
  assert.equal(metrics.get(ownerId).hunterMetrics.postsCompleted, 1);
  assert.equal(session.committed, 1);
  assert.equal(session.ended, 1);
});

test("completion without helpers records an explicit empty selection", async (t) => {
  const { post, metrics, session } = completionSetup(t);
  assert.equal((await complete([])).statusCode, 200);
  assert.deepEqual(post.completedResponseIds, []);
  assert.equal(metrics.size, 1);
  assert.equal(session.committed, 1);
});

test("completion does not credit other contacted helpers", async (t) => {
  const first = makeResponse(response1, helper1);
  const second = makeResponse(response2, helper2);
  const { metrics } = completionSetup(t, { responses: [first, second] });
  assert.equal((await complete([response1])).statusCode, 200);
  assert.equal(first.status, "completed");
  assert.equal(second.status, "pending");
  assert.equal(metrics.has(helper2), false);
});

test("completion rejects missing, malformed, duplicate, uncontacted and unauthorized selections", async (t) => {
  const { post, conversations } = completionSetup(t, { responses: [makeResponse(response1, helper1)] });
  assert.equal((await complete(undefined)).statusCode, 400);
  assert.equal((await complete(["bad"])).statusCode, 400);
  assert.equal((await complete([response1, response1.toUpperCase()])).statusCode, 400);
  assert.equal((await complete([response1], otherId)).statusCode, 403);
  conversations.length = 0;
  assert.equal((await complete([response1])).statusCode, 400);
  assert.equal(post.status, "live");
});

test("completed requirements cannot be completed twice or reopened", async (t) => {
  const { post } = completionSetup(t, { status: "completed", selection: [] });
  assert.equal((await complete([])).statusCode, 400);
  t.mock.method(Post, "findById", async () => post);
  const result = res();
  await updatePost({ params: { id: postId }, user: { _id: ownerId }, body: { status: "live" } }, result, next);
  assert.equal(result.statusCode, 400);
  delete post.completedResponseIds;
  const legacy = res();
  await updatePost({ params: { id: postId }, user: { _id: ownerId }, body: { status: "live" } }, legacy, next);
  assert.equal(legacy.statusCode, 400);
});

test("a concurrent completion prevents an already-started status change", async (t) => {
  const post = {
    author: ownerId,
    status: "live",
    async save() {
      assert.deepEqual(this.$where, { status: { $ne: "completed" } });
      const error = new Error("Status changed concurrently");
      error.name = "DocumentNotFoundError";
      throw error;
    },
  };
  t.mock.method(Post, "findById", async () => post);
  const result = res();
  await updatePost({ params: { id: postId }, user: { _id: ownerId }, body: { status: "cancelled" } }, result, next);
  assert.equal(result.statusCode, 409);
});

test("owner helper list shows selections for new completions and all conversations for legacy posts", async (t) => {
  let post = { _id: postId, author: ownerId, status: "completed", completedResponseIds: [response1] };
  t.mock.method(Post, "findById", () => ({ select: () => ({ lean: async () => post }) }));
  t.mock.method(Conversation, "find", () => ({ populate: () => ({ lean: async () => [
    { responseId: response1, helper: { _id: helper1, name: "One" } },
    { responseId: response2, helper: { _id: helper2, name: "Two" } },
  ] }) }));
  t.mock.method(Rating, "find", () => ({ select: () => ({ lean: async () => [] }) }));
  const request = { params: { postId }, user: { _id: ownerId } };
  const selected = res();
  await getPostHelpers(request, selected, next);
  assert.deepEqual(selected.body.helpers.map((helper) => helper._id), [helper1]);
  post = { ...post, completedResponseIds: [] };
  const none = res();
  await getPostHelpers(request, none, next);
  assert.deepEqual(none.body.helpers, []);
  delete post.completedResponseIds;
  const legacy = res();
  await getPostHelpers(request, legacy, next);
  assert.equal(legacy.body.helpers.length, 2);
  post.status = "live";
  post.completedResponseIds = [];
  const before = res();
  await getPostHelpers(request, before, next);
  assert.equal(before.body.helpers.length, 2);
});

test("owner and helper review endpoints reject unselected helpers but retain legacy eligibility", async (t) => {
  sessionMock(t);
  let post = { _id: postId, author: ownerId, status: "completed", completedResponseIds: [response1] };
  const conversation = { responseId: response2 };
  t.mock.method(Post, "findOne", () => ({ session: async () => post }));
  t.mock.method(Post, "findById", async () => post);
  t.mock.method(Conversation, "findOne", () => ({
    session: async () => conversation,
    then: (resolve) => Promise.resolve(conversation).then(resolve),
  }));
  t.mock.method(Rating, "findOne", () => ({
    session: async () => ({ _id: otherId }),
    then: (resolve) => Promise.resolve({ _id: otherId }).then(resolve),
  }));
  const ownerRequest = { body: { postId, helper: helper2, rating: 5 }, user: { _id: ownerId } };
  const helperRequest = { body: { postId, rating: 5 }, user: { _id: helper2 } };
  const ownerDenied = res();
  await rateUser(ownerRequest, ownerDenied, next);
  assert.equal(ownerDenied.statusCode, 403);
  const helperDenied = res();
  await reviewOwner(helperRequest, helperDenied, next);
  assert.equal(helperDenied.statusCode, 403);
  post.completedResponseIds = [response2];
  const ownerSelected = res();
  await rateUser(ownerRequest, ownerSelected, next);
  assert.equal(ownerSelected.statusCode, 409);
  const helperSelected = res();
  await reviewOwner(helperRequest, helperSelected, next);
  assert.match(helperSelected.body.message, /already reviewed/);
  delete post.completedResponseIds;
  const ownerLegacy = res();
  await rateUser(ownerRequest, ownerLegacy, next);
  assert.equal(ownerLegacy.statusCode, 409);
  const helperLegacy = res();
  await reviewOwner(helperRequest, helperLegacy, next);
  assert.match(helperLegacy.body.message, /already reviewed/);
});

test("review status exposes eligibility consistently with the stored selection", async (t) => {
  const post = { author: ownerId, status: "completed", completedResponseIds: [] };
  t.mock.method(Post, "findById", () => ({ select: () => ({ lean: async () => post }) }));
  t.mock.method(Conversation, "findOne", () => ({ lean: async () => ({ responseId: response1 }) }));
  t.mock.method(Rating, "findOne", () => ({ select: async () => null }));
  const request = { params: { postId }, user: { _id: helper1 } };
  const denied = res();
  await getReviewStatus(request, denied, next);
  assert.equal(denied.body.canReviewOwner, false);
  post.completedResponseIds = [response1];
  const allowed = res();
  await getReviewStatus(request, allowed, next);
  assert.equal(allowed.body.canReviewOwner, true);
  delete post.completedResponseIds;
  const legacy = res();
  await getReviewStatus(request, legacy, next);
  assert.equal(legacy.body.canReviewOwner, true);
});
