import { Router } from "express";
import {
  deleteAccount,
  getFeedPreferences,
  updateFeedPreferences,
  updateProfile
} from "../controllers/user.controller.js";
import { requireAuth } from "../middleware/require-auth.js";

export const userRouter = Router();

userRouter.patch("/me", requireAuth, updateProfile);
userRouter.delete("/me", requireAuth, deleteAccount);
userRouter.get("/me/feed-preferences", requireAuth, getFeedPreferences);
userRouter.patch("/me/feed-preferences", requireAuth, updateFeedPreferences);
