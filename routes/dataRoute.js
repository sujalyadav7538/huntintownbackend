import Router from "express";

import { getLivePosts, getStories } from "../controllers/dataController.js";

const router = Router();

router.get("/livePosts", getLivePosts);
router.get("/stories", getStories);

export default router;