import { getConfiguredModels, invokeWithModelFallback } from "./resume.service.js";

export type AssistantMessage = { role: "user" | "assistant"; content: string };

export type AssistantUser = { name: string; headline?: string | null } | null;

const MAX_HISTORY = 10;
const MAX_MESSAGE_CHARS = 2_000;

const PRODUCT_CONTEXT = `
ApplyEmail is an outreach copilot for job seekers and networkers.
The flow is five steps:
1. Resume: upload a PDF or DOCX (up to 8 MB) on the Research page. ApplyEmail extracts headline, skills, roles, industries and achievements.
2. Research: describe the companies you want and optional filters (industry, location, max team size, remote-friendly). It searches the live web, cites sources, ranks companies by fit from 0-100, and saves matches. Every search skips companies you have already seen.
3. People: open a company to discover decision-makers, founders and senior people from public sources such as team pages and LinkedIn. Free shows public profiles and skips email/phone lookup. Starter and Pro unlock verified work emails and phone numbers via ContactOut; the platform manages ContactOut access, and a personal ContactOut key can be saved in Settings as a fallback.
4. Email: on Starter and Pro, the AI writes a short, personalized email from your resume. You can edit everything before sending. Emails are sent as plain text through your connected Gmail, with your resume file attached automatically when you have uploaded one. Quick Send writes only a short note for a job post — there is no separate cover letter PDF.
5. Follow-up: one polite follow-up is scheduled automatically per sent email. Direct sends and Quick Send default to 4 days later; campaigns default to 7 days and let you choose the delay or turn follow-ups off. Follow-ups are skipped if the Gmail thread already has a reply, and can also be cancelled from Follow-ups.
Plans: Free is ₹0/month ($0) with 3 company searches each month and includes research, fit scores, hiring signals and public people discovery. Starter is ₹249/month ($3) with 30 searches. Pro is ₹499/month ($6) with 100 searches. Starter and Pro have the same outreach features: verified work emails and phone numbers, AI-written outreach, sending with automatic follow-ups, campaigns, the contacts directory and full sent history. Every non-admin account has a daily safety cap of 5 searches; admin accounts are unlimited. Billing checkout runs in demo/test mode and activates plans immediately when Razorpay keys are not configured.
Pages: Research (/workspace), Lead Finder (/lead-finder), Quick send (/quick-send), Companies (/companies), Campaigns (/campaigns), Follow-ups (/follow-ups), Sent (/sent), Contacts (/contacts), Billing (/billing), Settings (/settings).
Settings sections: Personal details, Sign-in methods, Plan & billing, Gmail integration, ContactOut API key, admin-only ContactOut test lab, and Delete account.
Your resume is stored privately against your account and only used for your own matches and emails. You can delete your account and workspace data from Settings.
`.trim();

function assistantModelId(): string | null {
  const models = getConfiguredModels();
  return models.find((model) => model.id === "google/gemini-2.5-flash")?.id ?? models[0]?.id ?? null;
}

export function isAssistantConfigured() {
  return assistantModelId() !== null;
}

function modelText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((part) => {
    if (typeof part === "string") return [part];
    if (typeof part === "object" && part !== null && "text" in part && typeof part.text === "string") {
      return [part.text];
    }
    return [];
  }).join("");
}

export async function replyToAssistant(input: {
  messages: AssistantMessage[];
  user?: AssistantUser;
}): Promise<{ reply: string; model: string }> {
  const modelId = assistantModelId();
  if (!modelId) {
    throw new Error("The assistant is not configured yet.");
  }

  const history = input.messages
    .slice(-MAX_HISTORY)
    .map((message) => ({
      role: message.role,
      content: message.content.slice(0, MAX_MESSAGE_CHARS)
    }));

  const system = [
    "You are Ava, the ApplyEmail product assistant.",
    "Answer in 2-4 short sentences. Be friendly, concrete and honest; no emojis, no markdown headings.",
    "Use only the product facts below. Never invent features, prices or integrations. If something is unknown, say you are not sure and point to Settings or support.",
    "If the question is unrelated to ApplyEmail or careers, answer briefly and steer back to how ApplyEmail can help.",
    "When the user seems stuck, suggest the exact page or next action.",
    input.user
      ? `The signed-in user is ${input.user.name}${input.user.headline ? ` (${input.user.headline})` : ""}.`
      : "The visitor is not signed in; do not assume any account data.",
    "",
    "ApplyEmail product facts:",
    PRODUCT_CONTEXT
  ].join("\n");

  const response = await invokeWithModelFallback(modelId, (model) => model.invoke([
    { role: "system", content: system },
    ...history
  ]));
  const reply = modelText(response.content).trim();
  if (!reply) throw new Error("The assistant returned an empty reply.");
  return { reply, model: modelId };
}
