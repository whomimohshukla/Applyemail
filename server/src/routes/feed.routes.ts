import { Router } from "express";
import {
  getFeedCompanyController,
  getFeedRefreshStatusController,
  listFeedController,
  refreshFeedController,
  saveFeedCompanyController,
  verifyFeedCompanyController
} from "../controllers/feed.controller.js";
import { requireAuth } from "../middleware/require-auth.js";

export const feedRouter = Router();

// Public, read-only feed endpoints. Only PublicCompany* rows are read.
feedRouter.get("/", listFeedController);
feedRouter.get("/companies/:identifier", getFeedCompanyController);

// Signed-in actions: save a public company to your private leads workspace,
// add an anonymous verification to the community count, or request an
// on-demand refresh of public sources.
feedRouter.post("/companies/:identifier/save", requireAuth, saveFeedCompanyController);
feedRouter.post("/companies/:identifier/verify", requireAuth, verifyFeedCompanyController);
feedRouter.post("/refresh", requireAuth, refreshFeedController);
feedRouter.get("/refresh/status", requireAuth, getFeedRefreshStatusController);
