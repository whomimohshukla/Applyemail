import assert from "node:assert/strict";
import test, { after, before } from "node:test";

type OutreachModule = typeof import("../src/services/outreach.service.js");

let outreach: OutreachModule;

before(async () => {
  process.env.DATABASE_URL ||= "postgresql://postgres:postgres@localhost:5432/applyemail?schema=public";
  process.env.SESSION_SECRET ||= "test-session-secret-at-least-32-chars-long";
  outreach = await import("../src/services/outreach.service.js");
});

after(async () => {
  // Importing the outreach service opens the shared Redis clients; close them
  // so the test process exits promptly instead of keeping sockets alive.
  const { redis, cacheRedis } = await import("../src/config/redis.js");
  await Promise.allSettled([redis.quit(), cacheRedis.quit()]);
});

test("standard email follows the sample: intro -> who I am -> my experience includes (prose) -> what I want", () => {
  const instructions = outreach
    .buildStandardBodyInstructions("Hi Laura,", "Thanks for your time.", null)
    .join("\n");
  const intro = instructions.indexOf("PART 1 — SHORT INTRO");
  const who = instructions.indexOf("PART 2 — WHO I AM");
  const experience = instructions.indexOf("PART 3 — MY EXPERIENCE INCLUDES");
  const want = instructions.indexOf("PART 4 — WHAT I WANT");
  assert.ok(intro > 0 && who > intro && experience > who && want > experience);
  assert.match(instructions, /sentence lead-in/i);
  assert.match(instructions, /NEVER a standalone heading/i);
  assert.match(instructions, /I'm particularly interested in the opportunity/i);
  assert.match(instructions, /would appreciate the chance to discuss/i);
  assert.match(instructions, /130-185 words before the sign-off/i);
  assert.match(instructions, /links LAST/i);
  assert.match(instructions, /no bullet or numbered lists/i);
});

test("recipient angle maps job titles and tailors the ask wording", () => {
  assert.equal(outreach.recipientEmailAngle("Head of Talent"), "recruiter");
  assert.equal(outreach.recipientEmailAngle("HR Manager"), "recruiter");
  assert.equal(outreach.recipientEmailAngle("Co-founder & CEO"), "founder");
  assert.equal(outreach.recipientEmailAngle("VP Product"), "product");
  assert.equal(outreach.recipientEmailAngle("Engineering Manager"), "engineering");
  assert.equal(outreach.recipientEmailAngle("Support Lead"), "generic");
  assert.equal(outreach.recipientEmailAngle(null), "generic");

  const build = (angle: Parameters<OutreachModule["buildStandardBodyInstructions"]>[3]) =>
    outreach.buildStandardBodyInstructions("Hello,", "Thanks for your time.", null, angle).join("\n");
  assert.match(build({ angle: "recruiter" }), /aligns with the requirements/i);
  assert.match(build({ angle: "founder" }), /help you build/i);
  assert.match(build({ angle: "engineering" }), /contribute to your engineering team/i);
  assert.match(build({ angle: "product" }), /support your product goals/i);
});

test("recipient persona distinguishes founders, founding engineers, IC peers, leaders, HR and other roles", () => {
  assert.equal(outreach.detectRecipientPersona("Co-founder & CEO"), "founder");
  assert.equal(outreach.detectRecipientPersona("Founder"), "founder");
  assert.equal(outreach.detectRecipientPersona("Founding Engineer"), "founding_engineer");
  assert.equal(outreach.detectRecipientPersona("First Software Engineer"), "founding_engineer");
  assert.equal(outreach.detectRecipientPersona("Senior Software Engineer"), "engineer");
  assert.equal(outreach.detectRecipientPersona("Staff Backend Engineer"), "engineer");
  assert.equal(outreach.detectRecipientPersona("Engineering Manager"), "engineering_leader");
  assert.equal(outreach.detectRecipientPersona("VP of Engineering"), "engineering_leader");
  assert.equal(outreach.detectRecipientPersona("CTO"), "engineering_leader");
  assert.equal(outreach.detectRecipientPersona("Human Resources Manager"), "recruiter");
  assert.equal(outreach.detectRecipientPersona("Technical Recruiter"), "recruiter");
  assert.equal(outreach.detectRecipientPersona("Head of People"), "recruiter");
  assert.equal(outreach.detectRecipientPersona("VP Product"), "product");
  assert.equal(outreach.detectRecipientPersona("Product Designer"), "design");
  assert.equal(outreach.detectRecipientPersona("Operations Manager"), "operations");
  assert.equal(outreach.detectRecipientPersona("Growth Marketer"), "marketing");
  assert.equal(outreach.detectRecipientPersona("Account Executive"), "sales");
  assert.equal(outreach.detectRecipientPersona(null), "generic");
});

test("persona prompt lines tailor the ask and never treat a peer engineer as HR", () => {
  const build = (persona: Parameters<typeof outreach.buildStandardBodyInstructions>[3] extends infer O
    ? O extends { persona?: infer P } ? P : never
    : never) =>
    outreach.buildStandardBodyInstructions("Hello,", "Thanks for your time.", null, { persona }).join("\n");

  const engineer = build("engineer");
  assert.match(engineer, /NOT HR/i);
  assert.match(engineer, /not asking you to hire me/i);
  assert.match(engineer, /pointer to the right person/i);
  assert.match(engineer, /PROOF OF WORK/i);
  assert.doesNotMatch(engineer, /contribute to your engineering team/i);

  const founder = build("founder");
  assert.match(founder, /end-to-end ownership/i);
  assert.match(founder, /help you build/i);
  assert.match(founder, /PROOF OF WORK/i);

  const founding = build("founding_engineer");
  assert.match(founding, /zero-to-one/i);
  assert.match(founding, /end-to-end/i);

  const leader = build("engineering_leader");
  assert.match(leader, /contribute to your engineering team/i);

  assert.match(build("recruiter"), /aligns with the requirements/i);
  assert.match(build("product"), /support your product goals/i);
  assert.match(build("operations"), /workflows/i);
  assert.match(build("design"), /design and product work/i);
  assert.match(build("marketing"), /growth and marketing goals/i);
  assert.match(build("sales"), /customers and revenue goals/i);
});

test("recipient persona override wins over title detection; auto falls back to title", () => {
  const detected = outreach.resolveRecipientPersona("Senior Software Engineer");
  assert.equal(detected.persona, "engineer");
  assert.equal(detected.source, "detected");
  assert.match(detected.label, /engineer/i);

  const overridden = outreach.resolveRecipientPersona("Senior Software Engineer", "founder");
  assert.equal(overridden.persona, "founder");
  assert.equal(overridden.source, "user");

  assert.equal(outreach.resolveRecipientPersona("Senior Software Engineer", "auto").persona, "engineer");
  const generic = outreach.resolveRecipientPersona(null);
  assert.equal(generic.persona, "generic");
  assert.equal(generic.source, "generic");
  assert.equal(outreach.normalizeRecipientPersonaOverride("founding engineer"), "founding_engineer");
  assert.equal(outreach.normalizeRecipientPersonaOverride("nonsense-role"), null);
});

test("intro context classification: referred and role contexts, never invented", () => {
  assert.equal(
    outreach.classifyEmailContext("I received her automatic reply mentioning that I should contact you"),
    "referred"
  );
  assert.equal(outreach.classifyEmailContext("Referred by Sarah Chen, our mutual contact"), "referred");
  assert.equal(
    outreach.classifyEmailContext("Interested in the Senior Full Stack Engineer role at PRODA"),
    "specific-role"
  );
  assert.equal(outreach.classifyEmailContext("Reach out about relevant opportunities"), "general");
  assert.equal(outreach.classifyEmailContext("", null, undefined), "general");

  const referred = outreach
    .buildStandardBodyInstructions("Hello,", "Thanks for your time.", null, {
      contextKind: "referred",
      contextNote: "I contacted Laura Beatty about the Senior Full Stack Engineer role at PRODA."
    })
    .join("\n");
  assert.match(referred, /automatic reply mentioning that I should contact you/i);
  assert.match(referred, /NEVER invent a person/i);
  assert.match(referred, /Laura Beatty/);

  const general = outreach.buildStandardBodyInstructions("Hello,", "Thanks for your time.", null).join("\n");
  assert.doesNotMatch(general, /automatic reply mentioning that I should contact you/i);
  assert.match(general, /a direct, honest reason for writing/i);
});

test("custom polish instructions are trimmed and bounded", () => {
  assert.equal(outreach.normalizePolishInstructions("  focus on backend work \n"), "focus on backend work");
  assert.equal(outreach.normalizePolishInstructions(undefined), "");
  const long = "a".repeat(1_200);
  assert.equal(outreach.normalizePolishInstructions(long).length, 1_000);
});

test("polish instructions prompt is empty by default and high priority when supplied", () => {
  assert.equal(outreach.polishInstructionsPrompt("   "), "");
  const prompt = outreach.polishInstructionsPrompt("Make the intro shorter and ask for a 15-minute call.");
  assert.match(prompt, /^USER-REQUESTED CHANGES/);
  assert.match(prompt, /Make the intro shorter and ask for a 15-minute call\./);
  assert.match(prompt, /highest priority after factual truth/i);
  assert.match(prompt, /user's request wins/i);
  assert.match(prompt, /never invent/i);
});

test("polish prompt treats user-stated intro facts (prior contact, auto-reply) as supplied facts", () => {
  const prompt = outreach.polishInstructionsPrompt(
    "Start by saying I recently reached out to Laura Beatty and her automatic reply told me to contact you."
  );
  assert.match(prompt, /user-supplied facts/i);
  assert.match(prompt, /automatic reply/i);
});

test("formatted sample email keeps paragraph order, prose experience, and links last", () => {
  const body = outreach.formatRawEmailBody(
    [
      "Hi Team,",
      "",
      "I recently reached out to Laura Beatty regarding the Senior Full Stack Engineer position at PRODA. I received her automatic reply mentioning that I should contact you for further assistance.",
      "",
      "I'm Mimoh Shukla, a Full Stack Engineer currently working with a UK-based PropTech startup, Taurgo. I have hands-on experience building and shipping production applications using TypeScript, React, Next.js, Node.js, PostgreSQL, Redis, and AWS.",
      "",
      "My experience includes designing backend systems, building data-intensive workflows, integrating AI/LLM-powered features using Claude, Gemini, and OpenAI APIs, and taking features from development to production.",
      "",
      "I'm particularly interested in the opportunity at PRODA and would appreciate the chance to discuss how my experience could contribute to your engineering team.",
      "",
      "I've attached my resume for your consideration.",
      "",
      "Thanks for your time.",
      "",
      "Best regards,",
      "Mimoh Shukla",
      "Full Stack Engineer",
      "Email: mimoh@example.com",
      "GitHub: https://github.com/mimoh",
      "LinkedIn: https://www.linkedin.com/in/mimoh"
    ].join("\n"),
    { greeting: "Hello,", thanksLine: "Thanks for your time." }
  );

  const intro = body.indexOf("I recently reached out to Laura Beatty");
  const who = body.indexOf("I'm Mimoh Shukla");
  const experience = body.indexOf("My experience includes designing backend systems");
  const want = body.indexOf("I'm particularly interested in the opportunity at PRODA");
  const attached = body.indexOf("I've attached my resume");
  const thanks = body.indexOf("Thanks for your time.");
  const signoff = body.indexOf("Best regards,");
  const links = body.indexOf("LinkedIn: https://www.linkedin.com/in/mimoh");
  assert.ok(intro > 0 && who > intro && experience > who && want > experience);
  assert.ok(attached > want && thanks > attached && signoff > thanks && links > signoff);
  assert.match(body, /\n\nMy experience includes designing backend systems/);
  assert.equal(body.match(/Best regards,/g)?.length, 1);
});
