import Post from "../models/postSchema.js";
import Rating from "../models/ratingSchema.js";
import { POST_STATUS } from "../config/constants.js";
import { cityNameFor } from "../config/places.js";
import { visibleListings } from "../service/postSearchService.js";

const MAX_STORIES = 3;

export const getLivePosts = async (req, res, next) => {
  try {
    const count = await Post.countDocuments(visibleListings());
    res.status(200).json({ success: true, data: { count } });
  } catch (error) {
    next(error);
  }
};

/** GET /api/data/stories — real completed requirements with the requester's feedback */
export const getStories = async (req, res, next) => {
  try {
    const [completedCount, ratings] = await Promise.all([
      Post.countDocuments({ status: POST_STATUS.COMPLETED }),
      Rating.find({
        direction: { $ne: "helper_to_hunter" },
        rating: { $gte: 4 },
        comment: { $regex: /\S{3,}/ },
      })
        .sort({ createdAt: -1 })
        .limit(20)
        .populate("postId", "title category address location status")
        .lean(),
    ]);

    const seen = new Set();
    const stories = ratings
      .filter(({ postId }) => {
        if (postId?.status !== POST_STATUS.COMPLETED || seen.has(String(postId._id))) return false;
        return seen.add(String(postId._id));
      })
      .slice(0, MAX_STORIES)
      .map(({ _id, postId, rating, comment, createdAt }) => ({
        _id,
        title: postId.title,
        category: postId.category,
        city: cityNameFor(postId),
        rating,
        comment,
        completedAt: createdAt,
      }));

    res.status(200).json({ success: true, completedCount, stories });
  } catch (error) {
    next(error);
  }
};