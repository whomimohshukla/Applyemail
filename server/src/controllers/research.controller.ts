import type { RequestHandler } from "express";
import { z } from "zod";
import { prisma } from "../config/database.js";
import {
  analyzeResume,
  draftResearchPrompt,
  extractResumeDocument,
  getConfiguredModels,
  getModelErrorCategory,
  getModelErrorMessage,
  getModelReadiness,
  isModelConfigured,
  mergeExtractedResumeContact
} from "../services/resume.service.js";
import {
  modelIdSchema,
  researchRequestSchema,
  resumeProfileSchema
} from "../services/research.schemas.js";
import {
  getResearchSynthesisErrorMessage,
  getTavilyErrorMessage,
  isWebSearchConfigured,
  researchCompanies,
  ResearchResultsError,
  ResearchSynthesisError,
  TavilySearchError
} from "../services/company-research.agent.js";
import { findOrCreateCompanyLead } from "../services/company-leads.service.js";
import {
  deleteResumeFile,
  saveResumeFile
} from "../services/resume-storage.service.js";
import { assertResearchAllowed, invalidateBillingCache, ResearchLimitError } from "../services/subscription.service.js";
import { bumpCacheVersion, cacheDel, cached, cachedVersioned } from "../services/cache.service.js";

const resumeFileNameSchema = z.string().trim().min(1).max(180).refine(
  (fileName) => /\.(pdf|docx)$/i.test(fileName),
  "Upload a PDF or DOCX resume."
);

/**
 * The Content-Type header is client-controlled, so also check the bytes.
 * A PDF must carry the `%PDF-` header and a DOCX must be a ZIP archive.
 * This keeps arbitrary/executable uploads out of the resume pipeline.
 */
function hasValidDocumentSignature(buffer: Buffer, mimeType: string): boolean {
  if (mimeType === "application/pdf") {
    return buffer.subarray(0, 1024).includes(Buffer.from("%PDF-"));
  }
  return buffer.length > 4 &&
    buffer[0] === 0x50 && buffer[1] === 0x4b &&
    buffer[2] === 0x03 && buffer[3] === 0x04;
}
export const getModels: RequestHandler = (_req, res) => {
  // Model readiness only changes when server env changes (a restart), so it
  // is safe for the browser to keep for a minute.
  res.set("Cache-Control", "private, max-age=60");
  res.json(getModelReadiness());
};

export const getResume: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    // The parsed profile is re-read on every workspace/quick-send/supply
    // load; cache the wire payload and invalidate on upload/edit below.
    const payload = await cached(`resume:${userId}`, 300, async () => {
      const resume = await prisma.resume.findUnique({
        where: { userId },
        select: { fileName: true, profile: true, updatedAt: true }
      });
      if (!resume) {
        return { resume: null };
      }
      const profile = resumeProfileSchema.parse(resume.profile);
      return {
        resume: {
          fileName: resume.fileName,
          profile,
          suggestedPrompt: draftResearchPrompt(profile),
          updatedAt: resume.updatedAt
        }
      };
    });
    res.json(payload);
  } catch (error) {
    next(error);
  }
};

export const updateResumeProfile: RequestHandler = async (req, res, next) => {
  try {
    const profile = resumeProfileSchema.safeParse(req.body);
    if (!profile.success) {
      res.status(400).json({ error: "Review the resume profile fields and try again." });
      return;
    }
    const userId = req.session.userId!;
    if (!await prisma.resume.findUnique({ where: { userId }, select: { id: true } })) {
      res.status(404).json({ error: "Upload a resume before editing its profile." });
      return;
    }
    const resume = await prisma.resume.update({
      where: { userId },
      data: { profile: profile.data }
    });
    await cacheDel(`resume:${userId}`);
    const storedProfile = resumeProfileSchema.parse(resume.profile);
    res.json({
      resume: {
        fileName: resume.fileName,
        profile: storedProfile,
        suggestedPrompt: draftResearchPrompt(storedProfile),
        updatedAt: resume.updatedAt
      }
    });
  } catch (error) {
    next(error);
  }
};

export const getResearchPreferences: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    const payload = await cached(`preferences:${userId}`, 300, async () => {
      const preferences = await prisma.researchPreferences.findUnique({
        where: { userId }
      });
      return {
        preferences: preferences
          ? {
              maxTeamSize: preferences.maxTeamSize,
              industries: preferences.industries,
              locations: preferences.locations,
              remoteFriendly: preferences.remoteFriendly,
              resultLimit: Math.max(10, preferences.resultLimit)
            }
          : { maxTeamSize: null, industries: [], locations: [], remoteFriendly: false, resultLimit: 10 }
      };
    });
    res.json(payload);
  } catch (error) {
    next(error);
  }
};

export const updateResearchPreferences: RequestHandler = async (req, res, next) => {
  try {
    const preferences = researchRequestSchema.shape.filters.safeParse(req.body);
    if (!preferences.success) {
      res.status(400).json({ error: "Check the company research preference fields." });
      return;
    }
    const saved = await prisma.researchPreferences.upsert({
      where: { userId: req.session.userId! },
      create: { userId: req.session.userId!, ...preferences.data },
      update: preferences.data
    });
    await cacheDel(`preferences:${req.session.userId!}`);
    res.json({
      preferences: {
        maxTeamSize: saved.maxTeamSize,
        industries: saved.industries,
        locations: saved.locations,
        remoteFriendly: saved.remoteFriendly,
        resultLimit: saved.resultLimit
      }
    });
  } catch (error) {
    next(error);
  }
};

export const uploadResume: RequestHandler = async (req, res, next) => {
  try {
    if (getConfiguredModels().length === 0) {
      res.status(503).json({ error: "Configure OPENAI_API_KEY or GEMINI_API_KEY in server/.env to analyze a resume." });
      return;
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: "Upload a PDF or DOCX resume." });
      return;
    }

    let rawFileName = req.header("x-resume-name") ?? "";
    try {
      rawFileName = decodeURIComponent(rawFileName);
    } catch {
      res.status(400).json({ error: "The uploaded file name is invalid." });
      return;
    }
    const fileName = resumeFileNameSchema.safeParse(rawFileName);
    if (!fileName.success) {
      res.status(400).json({ error: fileName.error.issues[0]?.message ?? "Choose a PDF or DOCX file." });
      return;
    }
    const modelId = modelIdSchema.safeParse(req.header("x-ai-model"));
    if (!modelId.success) {
      res.status(400).json({ error: "Select a supported AI model before uploading your resume." });
      return;
    }
    if (!isModelConfigured(modelId.data)) {
      res.status(400).json({ error: "The selected model's provider API key is not configured in server/.env." });
      return;
    }

    const mimeType = req.header("content-type")?.split(";")[0]?.trim();
    const supportedTypes: Record<string, RegExp> = {
      "application/pdf": /\.pdf$/i,
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document": /\.docx$/i
    };
    if (!mimeType || !supportedTypes[mimeType]?.test(fileName.data)) {
      res.status(400).json({ error: "The file extension and file type do not match." });
      return;
    }
    if (!hasValidDocumentSignature(req.body, mimeType)) {
      res.status(400).json({ error: "This file does not look like a valid PDF or DOCX document." });
      return;
    }

    const document = await extractResumeDocument(req.body, mimeType);
    const text = document.text;
    const userId = req.session.userId!;
    const filePath = await saveResumeFile(userId, fileName.data, req.body);
    let profile: Awaited<ReturnType<typeof analyzeResume>>;
    try {
      profile = mergeExtractedResumeContact(await analyzeResume(text, modelId.data), document.contact);
    } catch (error) {
      await deleteResumeFile(filePath).catch(() => undefined);
      console.error("Resume analysis provider request failed.", {
        modelId: modelId.data,
        category: getModelErrorCategory(error)
      });
      res.status(502).json({
        error: getModelErrorMessage(error, modelId.data)
      });
      return;
    }
    const resume = await prisma.resume.upsert({
      where: { userId },
      create: {
        userId,
        fileName: fileName.data,
        filePath,
        profile,
        chunks: [text]
      },
      update: {
        fileName: fileName.data,
        filePath,
        profile,
        chunks: [text]
      },
      select: { fileName: true, profile: true, chunks: true, updatedAt: true }
    });
    await cacheDel(`resume:${userId}`);
    const storedProfile = resumeProfileSchema.parse(resume.profile);
    res.status(201).json({
      resume: {
        fileName: resume.fileName,
        profile: storedProfile,
        suggestedPrompt: draftResearchPrompt(storedProfile),
        updatedAt: resume.updatedAt
      }
    });
  } catch (error) {
    if (error instanceof Error && /resume file|readable text|resume text/i.test(error.message)) {
      res.status(400).json({ error: error.message });
      return;
    }
    next(error);
  }
};

export const runResearch: RequestHandler = async (req, res, next) => {
  try {
    const input = researchRequestSchema.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: "Check the prompt, selected model, and research filters." });
      return;
    }
    try {
      await assertResearchAllowed(req.session.userId!);
    } catch (limitError) {
      if (limitError instanceof ResearchLimitError) {
        res.status(limitError.status).json({
          error: limitError.message,
          code: limitError.code,
          details: limitError.details
        });
        return;
      }
      throw limitError;
    }
    if (!isModelConfigured(input.data.modelId)) {
      res.status(400).json({ error: "The selected model's provider API key is not configured in server/.env." });
      return;
    }
    if (getConfiguredModels().length === 0 || !isWebSearchConfigured()) {
      res.status(503).json({
        error: "Company research is not configured. Add OPENAI_API_KEY or GEMINI_API_KEY, plus TINYFISH_API_KEY, STEEL_API_KEY, or TAVILY_API_KEY to server/.env."
      });
      return;
    }
    const resume = await prisma.resume.findUnique({
      where: { userId: req.session.userId! },
      select: { profile: true }
    });
    if (!resume) {
      res.status(409).json({ error: "Upload a resume before starting company research." });
      return;
    }
    const profile = resumeProfileSchema.parse(resume.profile);
    const researchRun = await prisma.researchRun.create({
      data: {
        userId: req.session.userId!,
        prompt: input.data.prompt,
        filters: input.data.filters,
        modelId: input.data.modelId,
        status: "PENDING"
      }
    });
    // The new run changes the sidebar list and the quota usage counts.
    await bumpCacheVersion("runs", req.session.userId!);
    await invalidateBillingCache(req.session.userId!);
    // Every search should feel fresh: exclude companies the user already has
    // and tell the research model to surface only new ones.
    const previouslySeen = await prisma.companyLead.findMany({
      where: { userId: req.session.userId! },
      select: { name: true, website: true },
      orderBy: { lastSeenAt: "desc" },
      take: 400
    });
    let researchResult: Awaited<ReturnType<typeof researchCompanies>>;
    const progressEvents: Array<{ type: string; stage?: string; message?: string; attempt?: unknown }> = [];
    try {
      researchResult = await researchCompanies({
        profile,
        prompt: input.data.prompt,
        filters: input.data.filters,
        modelId: input.data.modelId,
        excludeCompanies: previouslySeen,
        onEvent: (event) => {
          progressEvents.push(event);
        }
      });
    } catch (error) {
      const errorMessage = error instanceof TavilySearchError
        ? getTavilyErrorMessage(error)
        : error instanceof ResearchSynthesisError
          ? getResearchSynthesisErrorMessage(error)
          : error instanceof ResearchResultsError
            ? error.message
            : getModelErrorMessage(error, input.data.modelId);
      console.error("Company research provider request failed.", {
        modelId: input.data.modelId,
        category: error instanceof TavilySearchError
          ? `tavily_${error.category}`
          : error instanceof ResearchSynthesisError
            ? `synthesis_${error.category}`
            : error instanceof ResearchResultsError
              ? "empty_search_results"
              : getModelErrorCategory(error)
      });
      await prisma.researchRun.update({
        where: { id: researchRun.id },
        data: { status: "FAILED", error: errorMessage }
      });
      await bumpCacheVersion("runs", req.session.userId!);
      res.status(502).json({
        error: errorMessage
      });
      return;
    }

    const companies = researchResult.companies;
    const run = await prisma.$transaction(async (transaction) => {
      const uniqueResults: Array<{
        company: (typeof companies)[number];
        saved: Awaited<ReturnType<typeof findOrCreateCompanyLead>>;
      }> = [];
      for (const company of companies) {
        const enrichment = company.enrichment ?? {};
        const saved = await findOrCreateCompanyLead(
          transaction,
          req.session.userId!,
          {
            name: company.name,
            website: company.website,
            description: company.description,
            industry: company.industry,
            location: company.location,
            teamSize: company.teamSize,
            remoteFriendly: company.remoteFriendly,
            fitReason: company.fitReason,
            score: company.score,
            evidence: company.evidence,
            enrichment
          }
        );
        const existingIndex = uniqueResults.findIndex((result) => result.saved.lead.id === saved.lead.id);
        if (existingIndex === -1) {
          uniqueResults.push({ company, saved });
        } else if (company.score > uniqueResults[existingIndex]!.company.score) {
          uniqueResults[existingIndex] = {
            company,
            saved: { ...saved, seenBefore: uniqueResults[existingIndex]!.saved.seenBefore }
          };
        }
      }

      return transaction.researchRun.update({
        where: { id: researchRun.id },
        data: {
          status: "COMPLETED",
          error: null,
          companies: {
            create: uniqueResults.map(({ company, saved }) => ({
              leadId: saved.lead.id,
              name: company.name,
              website: company.website,
              description: company.description,
              industry: company.industry,
              location: company.location,
              teamSize: company.teamSize,
              remoteFriendly: company.remoteFriendly,
              fitReason: company.fitReason,
              score: company.score,
              evidence: company.evidence,
              enrichment: company.enrichment ?? {},
              seenBefore: saved.seenBefore
            }))
          }
        },
        include: {
          companies: {
            orderBy: { score: "desc" },
            include: { lead: { select: { id: true, status: true } } }
          }
        }
      });
    }, { maxWait: 10_000, timeout: 30_000 });
    // Completed runs add companies and change run counts everywhere.
    await bumpCacheVersion("runs", req.session.userId!);
    await bumpCacheVersion("leads", req.session.userId!);
    res.status(201).json({
      run,
      providersUsed: researchResult.providersUsed,
      providerTrace: researchResult.providerTrace,
      stages: progressEvents.filter((event) => event.type === "stage")
    });
  } catch (error) {
    next(error);
  }
};

export const getResearchRuns: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    // This list is fetched by both the sidebar (recent chats) and the
    // Research page on every load. The versioned cache collapses those
    // duplicate reads; the stale-PENDING cleanup now runs at most once per
    // cache window instead of as a write query on every GET.
    const payload = await cachedVersioned("runs", userId, "list", 120, async () => {
      await prisma.researchRun.updateMany({
        where: {
          userId,
          status: "PENDING",
          createdAt: { lt: new Date(Date.now() - 30 * 60 * 1000) }
        },
        data: {
          status: "FAILED",
          error: "This research run did not finish. You can reopen it and try again."
        }
      });
      const runs = await prisma.researchRun.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: 60,
        select: {
          id: true,
          prompt: true,
          filters: true,
          modelId: true,
          status: true,
          error: true,
          createdAt: true,
          _count: { select: { companies: true } }
        }
      });
      // Lead Finder lookups count toward the same research quota but are not
      // company research chats, so keep them out of the Recent chats list.
      const researchRuns = runs
        .filter((run) => {
          const filters = run.filters;
          return !(
            filters &&
            typeof filters === "object" &&
            !Array.isArray(filters) &&
            (filters as Record<string, unknown>).mode === "lead-finder"
          );
        })
        .slice(0, 20);
      return {
        runs: researchRuns.map(({ _count, ...run }) => ({
          ...run,
          companyCount: _count.companies
        }))
      };
    });
    res.json(payload);
  } catch (error) {
    next(error);
  }
};

export const getResearchRun: RequestHandler = async (req, res, next) => {
  try {
    const runId = z.string().cuid().safeParse(req.params.runId);
    if (!runId.success) {
      res.status(400).json({ error: "This research run could not be found." });
      return;
    }

    const run = await prisma.researchRun.findFirst({
      where: { id: runId.data, userId: req.session.userId! },
      include: {
        companies: {
          orderBy: { score: "desc" },
          include: { lead: { select: { id: true, status: true } } }
        }
      }
    });
    if (!run) {
      res.status(404).json({ error: "This research run could not be found." });
      return;
    }
    res.json({ run });
  } catch (error) {
    next(error);
  }
};
