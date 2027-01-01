import User from "../models/userSchema.js";
import mongoose from "mongoose";
import cloudinary from "../utils/cloudinary.js";
import {
  updateUserMetrics,
  getBadgeMetadata,
} from "../service/userMetricService.js";
import { METRIC_TYPES, GEO_TYPE } from "../config/constants.js";
import Metric from "../models/userMetricSchema.js";
import UserBadge from "../models/userBadgeSchema.js";
import UserShowcase from "../models/userShowCase.js";
import Post from "../models/postSchema.js";
import { cityCondition, cityNameFor, findCity } from "../config/places.js";
import { buildFieldsSearch, buildSearchRegex, parseSearchTerm, splitSearchTerms } from "../utils/search.js";

// Signed-out visitors see reputation and work, never contact details or coordinates.
const GUEST_PROFILE_FIELDS =
  "name bio about role avatar coverImage skills services website socialLinks address location rating trustscore isEmailVerified isPhoneVerified governmentVerificationStatus createdAt";
const MAX_HELPERS_PER_PAGE = 24;

const serializeBadges = (userBadge) =>
  (userBadge?.badges ?? []).map((badge) => {
    const metadata = getBadgeMetadata(badge.badgeId) || {};
    return {
      badgeId: badge.badgeId,
      level: badge.level,
      earnedAt: badge.earnedAt,
      name: metadata.name || badge.badgeId,
      description: metadata.description || "",
      icon: metadata.icon || "",
      category: metadata.category || "general",
      rarity: metadata.rarity || "common",
    };
  });

export const getUserProfile = async (req, res, next) => {
  try {
    const userId = req.user._id;

    const [user, initialMetric, posts, postsTotal, showcase, userBadge] = await Promise.all([
      User.findById(userId).select("-passwordHash -googleId -__v").lean(),

      Metric.findOne({
        userId,
      })
        .select("-userId -__v")
        .lean(),

      Post.find({
        author: userId,
      })
        .sort({ createdAt: -1, _id: -1 })
        .limit(10)
        .lean(),

      Post.countDocuments({ author: userId }),

      UserShowcase.findOne({
        userId,
      })
        .select("-userId -__v")
        .lean(),

      UserBadge.findOne({ userId }).lean(),
    ]);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    let metric = initialMetric;
    if (metric?.profileMetrics?.calculationVersion !== 2) {
      await updateUserMetrics(userId, [{ type: METRIC_TYPES.PROFILE }]);
      metric = await Metric.findOne({ userId }).select("-userId -__v").lean();
    }

    if (!metric) {
      return res.status(500).json({
        success: false,
        message: "User metric data is missing",
      });
    }

    return res.status(200).json({
      success: true,

      user: {
        ...user,
        metric,
        badges: serializeBadges(userBadge),
        posts,
        postsTotal,
        showcase: showcase || {
          items: [],
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

export const getPublicProfile = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (typeof id !== "string" || !id.trim()) {
      return res.status(400).json({
        success: false,
        message: "User ID is required",
      });
    }

    const publicUserId = id.trim();

    if (!mongoose.Types.ObjectId.isValid(publicUserId)) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    const user = await User.findOne({
      _id: publicUserId,
      isActive: true,
    })
      .select(req.user ? "-passwordHash -googleId -__v" : GUEST_PROFILE_FIELDS)
      .lean();

    if (user && !req.user) {
      user.address = cityNameFor(user);
      delete user.location;
    }

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    const [initialMetric, posts, postsTotal, showcase, userBadge] = await Promise.all([
      Metric.findOne({
        userId: user._id,
      })
        .select("-userId -__v")
        .lean(),

      Post.find({
        author: user._id,
      })
        .sort({ createdAt: -1, _id: -1 })
        .limit(10)
        .lean(),

      Post.countDocuments({ author: user._id }),

      UserShowcase.findOne({
        userId: user._id,
      })
        .select("-userId -__v")
        .lean(),

      UserBadge.findOne({ userId: user._id }).lean(),
    ]);

    let metric = initialMetric;
    if (metric?.profileMetrics?.calculationVersion !== 2) {
      await updateUserMetrics(user._id, [{ type: METRIC_TYPES.PROFILE }]);
      metric = await Metric.findOne({ userId: user._id })
        .select("-userId -__v")
        .lean();
    }

    return res.status(200).json({
      success: true,

      user: {
        ...user,
        metric,
        badges: serializeBadges(userBadge),
        posts,
        postsTotal,
        showcase: showcase || {
          items: [],
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

/** GET /api/profile/helpers — public directory of members who listed skills */
export const getHelpers = async (req, res, next) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(
      MAX_HELPERS_PER_PAGE,
      Math.max(1, parseInt(req.query.limit, 10) || 12),
    );
    const skip = (page - 1) * limit;

    const citySlug = typeof req.query.city === "string" ? req.query.city : "";
    const city = citySlug ? findCity(citySlug) : undefined;
    if (citySlug && !city) {
      return res.status(400).json({ success: false, message: "Unknown city" });
    }

    const and = [{ isActive: true, "skills.0": { $exists: true } }];
    if (city) and.push(cityCondition(city));
    for (const term of splitSearchTerms(parseSearchTerm(req.query.q))) {
      and.push({
        $or: buildFieldsSearch(buildSearchRegex(term), ["name", "role", "skills", "services"]),
      });
    }
    const query = { $and: and };

    const [users, total] = await Promise.all([
      User.find(query)
        .select(
          "name avatar role bio skills address location rating trustscore isEmailVerified isPhoneVerified governmentVerificationStatus",
        )
        .sort({ trustscore: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      User.countDocuments(query),
    ]);

    const metrics = await Metric.find({ userId: { $in: users.map((user) => user._id) } })
      .select("userId helperMetrics reviewMetrics responseMetrics")
      .lean();
    const metricByUser = new Map(metrics.map((metric) => [String(metric.userId), metric]));

    return res.status(200).json({
      success: true,
      total,
      hasMore: skip + users.length < total,
      helpers: users.map(({ address, location, skills, ...user }) => {
        const metric = metricByUser.get(String(user._id));
        const replies = metric?.responseMetrics?.helper;
        return {
          ...user,
          skills: skills.slice(0, 6),
          city: cityNameFor({ address, location }),
          completedJobs:
            (metric?.helperMetrics?.completedResponses ?? 0) +
            (metric?.helperMetrics?.chatCompletedResponses ?? 0),
          totalReviews: metric?.reviewMetrics?.totalReviews ?? 0,
          averageReplyMinutes: replies?.totalResponses
            ? Math.round(replies.averageResponseTime)
            : null,
        };
      }),
    });
  } catch (error) {
    next(error);
  }
};

export const getProfilePosts = async (req, res, next) => {
  try {
    const profileId = req.params.id ?? String(req.user._id);

    if (!mongoose.Types.ObjectId.isValid(profileId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid user id",
      });
    }

    if (req.params.id) {
      const profile = await User.findOne({
        _id: profileId,
        isActive: true,
      })
        .select("_id")
        .lean();

      if (!profile) {
        return res.status(404).json({
          success: false,
          message: "User not found",
        });
      }
    }

    const requestedSkip = Number.parseInt(String(req.query.skip ?? "0"), 10);
    const requestedLimit = Number.parseInt(String(req.query.limit ?? "10"), 10);
    const skip = Number.isFinite(requestedSkip) ? Math.max(0, requestedSkip) : 0;
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(10, Math.max(1, requestedLimit))
      : 10;
    const query = { author: profileId };

    const [posts, total] = await Promise.all([
      Post.find(query)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Post.countDocuments(query),
    ]);

    return res.status(200).json({
      success: true,
      posts,
      total,
      hasMore: skip + posts.length < total,
    });
  } catch (error) {
    next(error);
  }
};

const parseJSONField = (value, fieldName) => {
  if (typeof value !== "string") {
    return value;
  }

  try {
    return JSON.parse(value);
  } catch {
    const error = new Error(`Invalid ${fieldName} format`);
    error.statusCode = 400;
    throw error;
  }
};

const isValidCoordinates = (coordinates) => {
  if (!Array.isArray(coordinates) || coordinates.length !== 2) {
    return false;
  }

  const [longitude, latitude] = coordinates;

  return (
    typeof longitude === "number" &&
    Number.isFinite(longitude) &&
    typeof latitude === "number" &&
    Number.isFinite(latitude) &&
    longitude >= -180 &&
    longitude <= 180 &&
    latitude >= -90 &&
    latitude <= 90
  );
};

export const updateProfile = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    // --------------------------------------------------
    // Parse multipart/form-data fields
    // --------------------------------------------------

    let {
      name,
      role,
      bio,
      skills,
      services,
      address,
      coordinates,
      phone,
      website,
      about,
      socialLinks,
    } = req.body;

    skills = parseJSONField(skills, "skills");
    services = parseJSONField(services, "services");
    coordinates = parseJSONField(coordinates, "coordinates");
    socialLinks = parseJSONField(socialLinks, "socialLinks");

    // --------------------------------------------------
    // Validate fields before modifying user
    // --------------------------------------------------

    if (name !== undefined) {
      if (typeof name !== "string") {
        return res.status(400).json({
          success: false,
          message: "Name must be a string",
        });
      }

      name = name.trim();

      if (name.length < 2 || name.length > 100) {
        return res.status(400).json({
          success: false,
          message: "Name must be between 2 and 100 characters",
        });
      }
    }

    if (role !== undefined) {
      if (typeof role !== "string") {
        return res.status(400).json({
          success: false,
          message: "Role must be a string",
        });
      }

      role = role.trim();

      if (role.length > 100) {
        return res.status(400).json({
          success: false,
          message: "Role cannot exceed 100 characters",
        });
      }
    }

    if (bio !== undefined) {
      if (typeof bio !== "string") {
        return res.status(400).json({
          success: false,
          message: "Bio must be a string",
        });
      }

      bio = bio.trim();

      if (bio.length > 200) {
        return res.status(400).json({
          success: false,
          message: "Bio cannot exceed 200 characters",
        });
      }
    }

    if (about !== undefined) {
      if (typeof about !== "string") {
        return res.status(400).json({
          success: false,
          message: "About must be a string",
        });
      }

      about = about.trim();

      if (about.length > 1000) {
        return res.status(400).json({
          success: false,
          message: "About cannot exceed 1000 characters",
        });
      }
    }

    if (address !== undefined) {
      if (typeof address !== "string") {
        return res.status(400).json({
          success: false,
          message: "Address must be a string",
        });
      }

      address = address.trim();

      if (address.length > 500) {
        return res.status(400).json({
          success: false,
          message: "Address cannot exceed 500 characters",
        });
      }
    }

    if (phone !== undefined) {
      if (typeof phone !== "string") {
        return res.status(400).json({
          success: false,
          message: "Phone must be a string",
        });
      }

      phone = phone.trim();
    }

    if (website !== undefined) {
      if (typeof website !== "string") {
        return res.status(400).json({
          success: false,
          message: "Website must be a string",
        });
      }

      website = website.trim();
    }

    if (socialLinks !== undefined) {
      if (
        !socialLinks ||
        typeof socialLinks !== "object" ||
        Array.isArray(socialLinks)
      ) {
        return res.status(400).json({
          success: false,
          message: "Social links must be an object",
        });
      }

      const normalizedLinks = {};
      for (const field of [
        "website",
        "linkedin",
        "github",
        "twitter",
        "instagram",
        "facebook",
        "youtube",
      ]) {
        const value = socialLinks[field];
        if (value === undefined) continue;

        if (typeof value !== "string") {
          return res.status(400).json({
            success: false,
            message: `Social link ${field} must be a string`,
          });
        }

        const normalizedValue = value.trim();
        if (normalizedValue && !/^https?:\/\//i.test(normalizedValue)) {
          return res.status(400).json({
            success: false,
            message: `Social link ${field} must use HTTP or HTTPS`,
          });
        }

        normalizedLinks[field] = normalizedValue;
      }
      socialLinks = normalizedLinks;
    }

    // --------------------------------------------------
    // Validate skills
    // --------------------------------------------------

    if (skills !== undefined) {
      if (!Array.isArray(skills)) {
        return res.status(400).json({
          success: false,
          message: "Skills must be an array",
        });
      }

      if (skills.length > 50) {
        return res.status(400).json({
          success: false,
          message: "You cannot have more than 50 skills",
        });
      }

      const invalidSkill = skills.some(
        (skill) =>
          typeof skill !== "string" ||
          !skill.trim() ||
          skill.trim().length > 100,
      );

      if (invalidSkill) {
        return res.status(400).json({
          success: false,
          message: "Each skill must be a valid string",
        });
      }

      skills = [...new Set(skills.map((skill) => skill.trim()))];
    }

    if (services !== undefined) {
      if (
        !Array.isArray(services) ||
        services.length > 50 ||
        services.some((service) => typeof service !== "string" || service.trim().length > 100)
      ) {
        return res.status(400).json({
          success: false,
          message: "Services must be a list of up to 50 short names",
        });
      }

      services = [...new Set(services.map((service) => service.trim()).filter(Boolean))];
    }

    // --------------------------------------------------
    // Validate coordinates
    // --------------------------------------------------

    if (coordinates !== undefined && coordinates !== null) {
      if (!isValidCoordinates(coordinates)) {
        return res.status(400).json({
          success: false,
          message:
            "Coordinates must be [longitude, latitude] with valid ranges",
        });
      }
    }

    // --------------------------------------------------
    // Apply profile changes
    // --------------------------------------------------

    if (name !== undefined) {
      user.name = name;
    }

    if (role !== undefined) {
      user.role = role;
    }

    if (bio !== undefined) {
      user.bio = bio;
    }

    if (about !== undefined) {
      user.about = about;
    }

    if (skills !== undefined) {
      user.skills = skills;
    }

    if (services !== undefined) {
      user.services = services;
    }

    if (address !== undefined) {
      user.address = address;
    }

    if (phone !== undefined) {
      user.phone = phone;
    }

    if (website !== undefined) {
      user.website = website;
    }

    if (socialLinks !== undefined) {
      user.socialLinks = {
        ...(user.socialLinks?.toObject?.() ?? user.socialLinks ?? {}),
        ...socialLinks,
      };
    }

    // --------------------------------------------------
    // Location
    // --------------------------------------------------

    if (coordinates !== undefined) {
      if (coordinates === null) {
        user.location = undefined;
      } else {
        user.location = {
          type: GEO_TYPE.POINT,
          coordinates,
        };
      }
    }

    // --------------------------------------------------
    // Files
    // --------------------------------------------------

    const avatarFile = req.files?.avatar?.[0];
    const coverImageFile = req.files?.coverImage?.[0];
    const shouldRemoveAvatar = req.body.removeAvatar === "true";
    const shouldRemoveCoverImage = req.body.removeCoverImage === "true";

    let oldAvatarPublicId = null;
    let oldCoverPublicId = null;

    // --------------------------------------------------
    // Avatar
    // --------------------------------------------------

    if (avatarFile) {
      oldAvatarPublicId = user.avatar_public_id || null;

      user.avatar = avatarFile.path;
      user.avatar_public_id = avatarFile.filename;
    } else if (shouldRemoveAvatar) {
      oldAvatarPublicId = user.avatar_public_id || null;

      user.avatar = "";
      user.avatar_public_id = "";
    }

    // --------------------------------------------------
    // Cover image
    // --------------------------------------------------

    if (coverImageFile) {
      oldCoverPublicId = user.coverImage_public_id || null;

      user.coverImage = coverImageFile.path;
      user.coverImage_public_id = coverImageFile.filename;
    } else if (shouldRemoveCoverImage) {
      oldCoverPublicId = user.coverImage_public_id || null;

      user.coverImage = "";
      user.coverImage_public_id = "";
    }

    // --------------------------------------------------
    // Save user
    // --------------------------------------------------

    await user.save();

    // --------------------------------------------------
    // Delete old Cloudinary assets AFTER DB succeeds
    // --------------------------------------------------

    const cloudinaryDeletePromises = [];

    if (oldAvatarPublicId && oldAvatarPublicId !== user.avatar_public_id) {
      cloudinaryDeletePromises.push(
        cloudinary.uploader.destroy(oldAvatarPublicId),
      );
    }

    if (oldCoverPublicId && oldCoverPublicId !== user.coverImage_public_id) {
      cloudinaryDeletePromises.push(
        cloudinary.uploader.destroy(oldCoverPublicId),
      );
    }

    if (cloudinaryDeletePromises.length) {
      await Promise.allSettled(cloudinaryDeletePromises);
    }

    // --------------------------------------------------
    // Update profile metric
    // --------------------------------------------------

    await updateUserMetrics(user._id, [
      {
        type: METRIC_TYPES.PROFILE,
      },
    ]);

    // --------------------------------------------------
    // Return sanitized user
    // --------------------------------------------------

    const updatedUser = await User.findById(user._id)
      .select("-passwordHash -googleId -__v")
      .lean();

    return res.status(200).json({
      success: true,
      message: "Profile updated successfully",
      user: updatedUser,
    });
  } catch (error) {
    next(error);
  }
};

export const getMyMetric = async (req, res, next) => {
  try {
    let metric = await Metric.findOne({
      userId: req.user._id,
    });

    if (metric?.profileMetrics?.calculationVersion !== 2) {
      await updateUserMetrics(req.user._id, [{ type: METRIC_TYPES.PROFILE }]);
      metric = await Metric.findOne({ userId: req.user._id });
    }

    if (!metric) {
      return res.status(404).json({
        success: false,
        message: "Metric not found",
      });
    }

    return res.status(200).json({
      success: true,
      metric,
    });
  } catch (error) {
    next(error);
  }
};

export const getMyBadges = async (req, res, next) => {
  try {
    const userBadge = await UserBadge.findOne({
      userId: req.user._id,
    });

    if (!userBadge) {
      return res.status(200).json({
        success: true,
        badges: [],
      });
    }

    return res.status(200).json({
      success: true,
      badges: serializeBadges(userBadge),
    });
  } catch (error) {
    next(error);
  }
};
