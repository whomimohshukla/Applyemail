import type { RequestHandler } from "express";
import { z } from "zod";
import {
  generateFollowUpDraftForMessage,
  generateReplyDraftForMessage,
  getFollowUpThread,
  getInboxSummary,
  listFollowUpInbox,
  scheduleOrSendFollowUp,
  sendReplyToConversation
} from "../services/followup-inbox.service.js";

const idSchema = z.string().trim().min(1).max(64);

const followUpActionSchema = z.object({
  action: z.enum(["schedule", "send_now"]).default("schedule"),
  days: z.number().int().min(1).max(30).default(4),
  subject: z.string().trim().max(200).optional(),
  body: z.string().trim().max(4000).optional()
}).strict();

const replyActionSchema = z.object({
  subject: z.string().trim().max(200).optional(),
  body: z.string().max(8000)
}).strict();

function param(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

/** Conversation list for the separate Follow-ups inbox. */
export const getFollowUpInbox: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const refresh = String(req.query.refresh ?? "") === "1" || String(req.query.refresh ?? "") === "true";
    const inbox = await listFollowUpInbox(userId, { refresh });
    res.json(inbox);
  } catch (error) {
    next(error);
  }
};

/** Lightweight activity summary for the sidebar/notification badge. */
export const getInboxActivity: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    res.json(await getInboxSummary(userId));
  } catch (error) {
    next(error);
  }
};

/** One sent email thread with its follow-up state and Gmail replies. */
export const getFollowUpThreadController: RequestHandler = async (req, res) => {
  try {
    const messageId = idSchema.safeParse(param(req.params.messageId));
    if (!messageId.success) {
      res.status(400).json({ error: "Check the email and try again." });
      return;
    }
    const thread = await getFollowUpThread(req.session.userId!, messageId.data);
    res.json(thread);
  } catch (error) {
    res.status(404).json({
      error: error instanceof Error ? error.message : "Could not load this conversation."
    });
  }
};

/** Draft a fresh follow-up based on the original email (AI with safe fallback). */
export const generateFollowUpDraftController: RequestHandler = async (req, res) => {
  try {
    const messageId = idSchema.safeParse(param(req.params.messageId));
    if (!messageId.success) {
      res.status(400).json({ error: "Check the email and try again." });
      return;
    }
    const draft = await generateFollowUpDraftForMessage(req.session.userId!, messageId.data);
    res.json({ draft });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not write a follow-up right now."
    });
  }
};

/** Draft a plain-text reply to the latest reply in this thread (never sends). */
export const generateReplyDraftController: RequestHandler = async (req, res) => {
  try {
    const messageId = idSchema.safeParse(param(req.params.messageId));
    if (!messageId.success) {
      res.status(400).json({ error: "Check the email and try again." });
      return;
    }
    const draft = await generateReplyDraftForMessage(req.session.userId!, messageId.data);
    res.json({ draft });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not write a reply right now."
    });
  }
};

/** Send an explicit reply in the same Gmail thread. */
export const sendReplyController: RequestHandler = async (req, res) => {
  try {
    const messageId = idSchema.safeParse(param(req.params.messageId));
    const input = replyActionSchema.safeParse(req.body ?? {});
    if (!messageId.success || !input.success) {
      res.status(400).json({ error: "Check the reply text and try again." });
      return;
    }
    if (!input.data.body.trim()) {
      res.status(400).json({ error: "Write a reply message first." });
      return;
    }
    const result = await sendReplyToConversation({
      userId: req.session.userId!,
      messageId: messageId.data,
      subject: input.data.subject,
      body: input.data.body
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not send this reply."
    });
  }
};

/** Schedule, reschedule, edit or immediately send the single follow-up. */
export const scheduleFollowUpController: RequestHandler = async (req, res) => {
  try {
    const messageId = idSchema.safeParse(param(req.params.messageId));
    const input = followUpActionSchema.safeParse(req.body ?? {});
    if (!messageId.success || !input.success) {
      res.status(400).json({ error: "Check the follow-up text and schedule and try again." });
      return;
    }
    const result = await scheduleOrSendFollowUp({
      userId: req.session.userId!,
      messageId: messageId.data,
      ...input.data
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not save this follow-up."
    });
  }
};
