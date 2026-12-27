import { z } from "zod";
import type { RequestHandler } from "express";
import { userModel } from "../models/user.model.js";
import { prisma, sessionPool } from "../config/database.js";
import { bumpCacheVersion, cacheDel } from "../services/cache.service.js";

const updateProfileSchema = z.object({
  name: z.string().trim().min(1).max(80)
}).strict();

const feedPreferenceSchema = z.object({
  publicFeedOptOut: z.boolean()
}).strict();

export const getFeedPreferences: RequestHandler = async (req, res, next) => {
  try {
    const preference = await userModel.getPublicFeedPreference(req.session.userId!);
    if (!preference) {
      res.status(404).json({ error: "Account not found." });
      return;
    }
    res.json({ publicFeedOptOut: preference.publicFeedOptOut });
  } catch (error) {
    next(error);
  }
};

export const updateFeedPreferences: RequestHandler = async (req, res, next) => {
  try {
    const parsed = feedPreferenceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "publicFeedOptOut must be true or false." });
      return;
    }
    const userId = req.session.userId!;
    const preference = await userModel.setPublicFeedOptOut(userId, parsed.data.publicFeedOptOut);
    if (parsed.data.publicFeedOptOut) {
      // Opting out removes this user's existing anonymous verifications so
      // their contribution no longer affects public counts.
      await prisma.companyVerification.deleteMany({ where: { userId } });
    }
    await bumpCacheVersion("feed", "global");
    res.json({ publicFeedOptOut: preference.publicFeedOptOut });
  } catch (error) {
    next(error);
  }
};

export const updateProfile: RequestHandler = async (req, res, next) => {
  try {
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Name must be between 1 and 80 characters" });
      return;
    }
    const user = await userModel.updateName(req.session.userId!, parsed.data.name);
    await cacheDel(`me:${req.session.userId!}`);
    res.json({ user: { id: user.id, email: user.email, name: user.name } });
  } catch (error) {
    next(error);
  }
};

export const deleteAccount: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    await userModel.delete(userId);
    await cacheDel(`me:${userId}`, `premium:${userId}`, `admin:${userId}`, `billing:${userId}`);
    // Sign out every device, not just the browser that requested deletion.
    await sessionPool.query("DELETE FROM user_sessions WHERE sess->>'userId' = $1", [userId]);
    req.session.destroy((error) => {
      if (error) {
        next(error);
        return;
      }
      res.clearCookie("applyemail.sid");
      res.status(204).end();
    });
  } catch (error) {
    next(error);
  }
};
