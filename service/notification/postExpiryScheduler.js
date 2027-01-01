import Post from "../../models/postSchema.js";
import Notification from "../../models/notificationSchema.js";
import { POST_STATUS, NOTIFICATION_ACTIONS } from "../../config/constants.js";
import { NotificationManager } from "../../utils/notificationManager.js";

const EXPIRING_WINDOW_MS = 24 * 60 * 60 * 1000;

// A renewed post gets a fresh round of notices, so ignore ones from before this expiry.
async function hasNotification(postId, action, since) {
  return Notification.exists({
    action,
    "data.postId": postId,
    createdAt: { $gte: since },
  });
}

export async function processPostExpiry() {
  const now = new Date();
  const expiringBefore = new Date(now.getTime() + EXPIRING_WINDOW_MS);

  const expiringPosts = await Post.find({
    status: { $in: [POST_STATUS.LIVE, POST_STATUS.IN_PROGRESS] },
    expiresAt: { $gt: now, $lte: expiringBefore },
  }).populate("author", "_id name");

  for (const post of expiringPosts) {
    const windowStart = new Date(post.expiresAt.getTime() - EXPIRING_WINDOW_MS);
    if (!(await hasNotification(post._id, NOTIFICATION_ACTIONS.POST_EXPIRING, windowStart))) {
      await NotificationManager.postExpiring({ userId: post.author._id, post });
    }
  }

  const expiredPosts = await Post.find({
    status: { $in: [POST_STATUS.LIVE, POST_STATUS.IN_PROGRESS] },
    expiresAt: { $lte: now },
  }).populate("author", "_id name");

  for (const post of expiredPosts) {
    const updated = await Post.updateOne(
      { _id: post._id, status: { $in: [POST_STATUS.LIVE, POST_STATUS.IN_PROGRESS] } },
      { $set: { status: POST_STATUS.EXPIRED } },
    );

    if (updated.modifiedCount && !(await hasNotification(post._id, NOTIFICATION_ACTIONS.POST_EXPIRED, post.expiresAt))) {
      await NotificationManager.postExpired({ userId: post.author._id, post });
    }
  }
}

export function startPostExpiryScheduler() {
  const interval = setInterval(() => {
    processPostExpiry().catch(() => undefined);
  }, 60 * 1000);

  interval.unref?.();
  void processPostExpiry();
  return interval;
}