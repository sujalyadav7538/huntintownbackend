import { Router } from "express";
import { describePlace, searchPlaces } from "../controllers/locationController.js";

const router = Router();

router.get("/search", searchPlaces);
router.get("/reverse", describePlace);

export default router;