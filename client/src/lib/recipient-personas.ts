export type RecipientPersona =
  | "founder"
  | "founding_engineer"
  | "engineering_leader"
  | "engineer"
  | "recruiter"
  | "product"
  | "design"
  | "operations"
  | "marketing"
  | "sales"
  | "generic";

export type RecipientPersonaInfo = {
  persona: RecipientPersona;
  source: "user" | "detected" | "generic";
  label: string;
};

export const RECIPIENT_PERSONA_OPTIONS: Array<{
  id: RecipientPersona;
  label: string;
  description: string;
}> = [
  { id: "founder", label: "Founder / executive", description: "Owns the company — leads with end-to-end ownership and what you can help build." },
  { id: "founding_engineer", label: "Founding engineer", description: "0→1 builder — talks shipping end-to-end from scratch." },
  { id: "engineering_leader", label: "Engineering leader", description: "Owns the engineering team — talks systems, reliability and delivery." },
  { id: "engineer", label: "Senior engineer (peer)", description: "Individual contributor, not HR — asks for perspective or a pointer, never to hire you." },
  { id: "recruiter", label: "Recruiter / HR", description: "Hires for the team — focuses on role fit, availability and process." },
  { id: "product", label: "Product", description: "Owns the product — focuses on user impact and outcomes." },
  { id: "design", label: "Design", description: "Owns design and craft — focuses on UX, design systems and user outcomes." },
  { id: "operations", label: "Operations", description: "Runs workflows and process — focuses on automation, reliability and efficiency." },
  { id: "marketing", label: "Marketing / growth", description: "Owns growth, brand or content — focuses on reach, conversion and pipeline." },
  { id: "sales", label: "Sales / customer success", description: "Owns customers and revenue — focuses on adoption, retention and growth." },
  { id: "generic", label: "General contact", description: "Balanced email that treats the recipient as a general contact." }
];

export const PERSONA_LABEL_BY_ID: Record<RecipientPersona, string> = Object.fromEntries(
  RECIPIENT_PERSONA_OPTIONS.map((option) => [option.id, option.label])
) as Record<RecipientPersona, string>;

/**
 * Lightweight client-side preview of persona detection, only used before the
 * server's `recipientPersona` arrives (the server is the source of truth).
 */
export function previewRecipientPersona(position: string | null | undefined): RecipientPersona {
  const title = (position ?? "").toLowerCase().replace(/[._/•|–—,()]+/g, " ").replace(/\s+/g, " ").trim();
  if (!title) return "generic";
  if (/\b(recruit(?:er|ing|ment)?|talent|human\s+resources?|\bhr\b|people\s+(?:ops|operations|team|partner|lead|manager|director|chief)|head\s+of\s+(?:people|talent)|hiring\s+manager|staffing|sourcer)\b/.test(title)) return "recruiter";
  if (/\b(co[\s-]?founder|founder|owner|proprietor|entrepreneur|managing\s+partner|partner|ceo|chief\s+executive|president|chairman|managing\s+director|cfo|chief\s+financial)\b/.test(title)) return "founder";
  if (/\b(founding|first|early)\s+(?:(?:software|full[\s-]?stack|backend|frontend|front[\s-]?end|back[\s-]?end|ai|ml|platform|data|infrastructure|product)\s+)?(?:engineer|developer|swe|dev|technical\s+staff)\b|\bengineer\s*(?:#\s*)?0?[1-4]\b|\bfounding\s+(?:team|member)\b/.test(title)) return "founding_engineer";
  const engineering = /\b(engineer(?:ing)?|software|developer|programmer|swe|architect|devops|sre|site\s+reliability|platform|infrastructure|technical|technology|cto|chief\s+(?:technology|technical)\s+officer|qa|data\s+scientist|machine\s+learning|\bml\b|\bai\b|backend|frontend|full[\s-]?stack|mobile|ios|android|cloud|security|database)\b/.test(title);
  const leader = /\b(cto|chief\s+(?:technology|technical)|vp|vice\s+president|head|director|manager|lead)\b/.test(title);
  if (engineering && leader) return "engineering_leader";
  if (engineering) return "engineer";
  if (/\b(design(?:er|ing)?|ux|ui|user\s+experience|user\s+interface|creative|graphic|illustrat|brand\s+design)\b/.test(title)) return "design";
  if (/\bproduct\b|\bcpo\b|chief\s+product/.test(title)) return "product";
  if (/\b(operations?|ops|revops|business\s+operations|supply\s+chain|logistics|procurement|program\s+manager|project\s+manager|chief\s+of\s+staff|delivery\s+manager|office\s+manager|it\s+operations|warehouse|fulfillment|implementation|support(?:\s+(?:lead|manager|engineer|specialist))?|coo|chief\s+operating)\b/.test(title)) return "operations";
  if (/\b(marketing|growth|content|brand|communications?|seo|demand\s+gen(?:eration)?|social\s+media|community|public\s+relations|cmo|chief\s+marketing)\b/.test(title)) return "marketing";
  if (/\b(sales|business\s+development|account\s+(?:executive|manager|director)|partnerships?|revenue|customer\s+success|bdr|sdr|solutions\s+consultant|commercial)\b/.test(title)) return "sales";
  return "generic";
}

export function personaInfoFor(
  position: string | null | undefined,
  override: string,
  serverInfo?: RecipientPersonaInfo | null
): RecipientPersonaInfo {
  if (override) {
    const persona = (RECIPIENT_PERSONA_OPTIONS.some((option) => option.id === override)
      ? override
      : previewRecipientPersona(override)) as RecipientPersona;
    return { persona, source: "user", label: PERSONA_LABEL_BY_ID[persona] };
  }
  if (serverInfo && serverInfo.persona) return serverInfo;
  const persona = previewRecipientPersona(position);
  return {
    persona,
    source: persona === "generic" ? "generic" : "detected",
    label: PERSONA_LABEL_BY_ID[persona]
  };
}
