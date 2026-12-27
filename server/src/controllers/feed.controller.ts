import type { RequestHandler } from "express";
import { z } from "zod";
import {
  getFeedCompanyDetail,
  listFeed,
  savePublicCompanyToLeads,
  verifyPublicCompany
} from "../services/feed.service.js";
import {
  getFeedRefreshStatus,
  requestFeedRefresh
} from "../workers/feed.worker.js";

const verifyBodySchema = z.object({
  type: z.enum(["COMPANY_INFO", "HIRING", "FUNDING"]).optional().default("COMPANY_INFO")
}).strict();

export const listFeedController: RequestHandler = async (req, res, next) => {
  try {
    const result = await listFeed({
      tab: typeof req.query.tab === "string" ? req.query.tab : null,
      type: typeof req.query.type === "string" ? req.query.type : null,
      q: typeof req.query.q === "string" ? req.query.q : null,
      cursor: typeof req.query.cursor === "string" ? req.query.cursor : null,
      limit: typeof req.query.limit === "string" ? req.query.limit : null
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const refreshFeedController: RequestHandler = async (req, res, next) => {
  try {
    const outcome = await requestFeedRefresh();
    if (outcome.status === "disabled") {
      res.status(503).json({
        error: "Feed refresh is disabled on this server. Stored companies remain available.",
        status: outcome.status,
        retryAfterSeconds: 0
      });
      return;
    }
    if (outcome.status === "unavailable") {
      res.status(503).json({
        error: "Feed refresh is temporarily unavailable. Please try again shortly.",
        status: outcome.status,
        retryAfterSeconds: 0
      });
      return;
    }
    if (outcome.status === "cooldown" && outcome.retryAfterSeconds > 0) {
      res.setHeader("Retry-After", String(outcome.retryAfterSeconds));
    }
    res.status(outcome.status === "queued" ? 202 : 200).json(outcome);
  } catch (error) {
    next(error);
  }
};

export const getFeedRefreshStatusController: RequestHandler = async (_req, res, next) => {
  try {
    res.json(await getFeedRefreshStatus());
  } catch (error) {
    next(error);
  }
};

export const getFeedCompanyController: RequestHandler<{ identifier: string }> = async (req, res, next) => {
  try {
    const company = await getFeedCompanyDetail(req.params.identifier);
    if (!company) {
      res.status(404).json({ error: "Company not found in the public feed." });
      return;
    }
    res.json({ company });
  } catch (error) {
    next(error);
  }
};

export const verifyFeedCompanyController: RequestHandler<{ identifier: string }> = async (req, res, next) => {
  try {
    const parsed = verifyBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid verification type." });
      return;
    }
    const outcome = await verifyPublicCompany({
      userId: req.session.userId!,
      identifier: req.params.identifier,
      type: parsed.data.type
    });
    if (outcome.status === "not_found") {
      res.status(404).json({ error: "Company not found in the public feed." });
      return;
    }
    if (outcome.status === "opted_out") {
      res.status(403).json({
        error: "You've opted out of contributing to the public feed. Turn it back on in Settings to verify companies."
      });
      return;
    }
    res.json(outcome.result);
  } catch (error) {
    next(error);
  }
};

export const saveFeedCompanyController: RequestHandler<{ identifier: string }> = async (req, res, next) => {
  try {
    const outcome = await savePublicCompanyToLeads({
      userId: req.session.userId!,
      identifier: req.params.identifier
    });
    if (outcome.status === "not_found") {
      res.status(404).json({ error: "Company not found in the public feed." });
      return;
    }
    res.json({ saved: true, leadId: outcome.leadId, existed: outcome.existed });
  } catch (error) {
    if (error instanceof Error && /must contain at least one letter/.test(error.message)) {
      res.status(400).json({ error: "This company cannot be saved because its name is incomplete." });
      return;
    }
    next(error);
  }
};
