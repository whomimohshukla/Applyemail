import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Send, X } from "lucide-react";
import { LogoMark } from "./Logo.js";
import { Glyph } from "./Glyph.js";
import { StreamingStatus, StreamingText } from "./StreamingText.js";

type Tab = "demo" | "chat";

type Slide = {
  eyebrow: string;
  title: string;
  body: string;
  accent: string;
  visual: "resume" | "search" | "people" | "send" | "followup";
};

export const DEMO_SLIDES: Slide[] = [
  {
    eyebrow: "STEP 1 · RESUME",
    title: "Drop in your resume",
    body: "We read your skills and experience to understand what makes you a strong fit.",
    accent: "text-[#fcd571]",
    visual: "resume"
  },
  {
    eyebrow: "STEP 2 · RESEARCH",
    title: "Describe your ideal companies",
    body: "Tell us the size, industry and location you want. AI researches the web and ranks the best matches.",
    accent: "text-[#7bdead]",
    visual: "search"
  },
  {
    eyebrow: "STEP 3 · PEOPLE",
    title: "Find the decision-makers",
    body: "Open any match to discover founders and senior people from public sources. Starter and Pro unlock verified work emails.",
    accent: "text-[#7bdead]",
    visual: "people"
  },
  {
    eyebrow: "STEP 4 · EMAIL",
    title: "Send a tailored email",
    body: "On Starter and Pro, a short personal email is written from your resume — review and edit it, then send with your resume attached automatically.",
    accent: "text-[#f5917e]",
    visual: "send"
  },
  {
    eyebrow: "STEP 5 · FOLLOW-UP",
    title: "Follow up on autopilot",
    body: "If nobody replies, a polite follow-up goes out automatically. Replies stop it automatically.",
    accent: "text-[#fcd571]",
    visual: "followup"
  }
];

type Message = { id: number; from: "bot" | "user"; text: string };

const QUICK_REPLIES = [
  "What is ApplyEmail?",
  "How does it work?",
  "Is my resume safe?",
  "How do follow-ups work?"
];

function answerFor(raw: string): string {
  const q = raw.toLowerCase();

  if (/(^|\b)(hi|hello|hey|yo)(\b|$)/.test(q)) {
    return "Hey! I'm Ava, your ApplyEmail guide. Ask me how the flow works, how we find emails, or how follow-ups are scheduled.";
  }
  if (/(what is|about|explain|overview|platform|applyemail do)/.test(q)) {
    return "ApplyEmail is an outreach copilot. You upload a resume, describe the companies you want, and it researches and ranks matches. Open a match to discover decision-makers; on Starter and Pro it finds verified work emails, writes a short tailored email from your resume, sends it through your connected Gmail with your resume attached, and schedules a follow-up if nobody replies.";
  }
  if (/(resume|cv|upload|pdf|docx)/.test(q)) {
    return "Upload a PDF or DOCX (up to 8 MB) from the Research page. We extract your headline, skills, roles, industries and achievements so every email can reference your real experience. Re-upload any time — the latest file is the one attached to your emails.";
  }
  if (/(gmail|send|email account|smtp|deliver)/.test(q)) {
    return "Sending uses your Gmail on Starter and Pro. Connect it once in Settings → Gmail integration, approve the Gmail scopes, and the app can send as you. Emails go out as a short tailored note with your resume file attached when you've uploaded one. You always review and can edit the draft before it leaves.";
  }
  if (/(contactout|find email|decision|contact|people|lead)/.test(q)) {
    return "Open any company and people are discovered automatically from public sources. Free shows public profiles without email lookup. On Starter and Pro, ContactOut looks up verified work emails and phone numbers; each card shows role, location and social profiles with a Find email action, or Send email when an address is ready. The platform manages ContactOut access, and you can save a personal key in Settings as a fallback.";
  }
  if (/(follow|reminder|automatic|autopilot|4 days|four days|7 days)/.test(q)) {
    return "Direct sends and Quick Send schedule one polite follow-up 4 days later by default. Campaigns default to 7 days, and you can change the delay or turn follow-ups off. If the Gmail thread already has a reply, the follow-up is skipped automatically, and you can cancel or schedule one from Follow-ups.";
  }
  if (/(rank|match|score|fit|research|company|companies|shortlist)/.test(q)) {
    return "Research returns companies ranked by fit out of 100, with a short reason and links to the public sources behind each result. You can filter by industry, location, team size and remote-friendliness before running a search.";
  }
  if (/(how.*(flow|step)|workflow|process|steps|how (it|this|applyemail) works?)/.test(q)) {
    return "Five steps: 1) Upload your resume. 2) Describe ideal companies and run research. 3) Open a match to discover decision-makers. 4) On Starter and Pro, review the AI-written email and send it with your resume attached. 5) A polite follow-up is scheduled automatically — 4 days later for direct sends, or the delay you pick in a campaign — and skipped if they reply.";
  }
  if (/(price|cost|free|plan|pay|subscription)/.test(q)) {
    return "Free includes 3 company searches a month with evidence-backed matches, fit scores and hiring signals. Starter is ₹249/month ($3) for 30 searches and Pro is ₹499/month ($6) for 100; both unlock verified work emails, phone numbers, AI-written outreach, sending with automatic follow-ups, campaigns, and the contacts directory. Non-admin accounts also have a 5-search daily safety cap. Pick or switch plans in Billing.";
  }
  if (/(safe|privacy|private|secure|data)/.test(q)) {
    return "Your resume is stored privately against your account and only used to personalize your own emails and matches. Nothing is shared with other users, and you can delete your account and workspace data from Settings.";
  }
  if (/(login|sign in|sign up|account|start)/.test(q)) {
    return "Create an account from the homepage, choose a plan (Free, Starter or Pro), then head to the workspace. Step 1 is uploading a resume; Free covers research, while Starter and Pro unlock outreach.";
  }
  if (/(help|support|contact|issue|bug|problem)/.test(q)) {
    return "Tell me what you're trying to do and I'll walk you through it. For integration issues, check Settings — you can reconnect Gmail or update your ContactOut API key there.";
  }
  if (/(thank|thanks|great|nice|awesome)/.test(q)) {
    return "Anytime! Want a tour of the five steps, or help with your first search?";
  }
  return "Good question. ApplyEmail turns a resume and a goal into ranked companies. On Starter and Pro it adds verified decision-maker emails, a tailored email with your resume attached, and an automatic follow-up. Try asking about the resume step, email finding, Gmail sending, or follow-ups.";
}

function Visual({ kind }: { kind: Slide["visual"] }) {
  if (kind === "resume") {
    return (
      <div className="mx-auto w-full max-w-[230px] rounded-xl border border-white/15 bg-white/5 p-3">
        <div className="flex items-center gap-2">
          <span className="grid size-7 place-items-center rounded-md bg-[#f55b43]/20 text-[10px] font-bold text-[#f88e7b]">CV</span>
          <div className="flex-1">
            <div className="h-1.5 w-20 rounded-full bg-white/30" />
            <div className="mt-1 h-1.5 w-12 rounded-full bg-white/15" />
          </div>
        </div>
        <div className="mt-3 space-y-1.5">
          <div className="h-1.5 w-full rounded-full bg-white/12" />
          <div className="h-1.5 w-5/6 rounded-full bg-white/12" />
          <div className="h-1.5 w-2/3 rounded-full bg-white/12" />
        </div>
        <div className="mt-3 flex gap-1.5">
          <span className="rounded-full bg-[#26a665]/20 px-2 py-0.5 text-[8px] text-[#a6eac8]">React</span>
          <span className="rounded-full bg-[#f55b43]/20 px-2 py-0.5 text-[8px] text-[#f88e7b]">Product</span>
          <span className="rounded-full bg-[#fcd571]/20 px-2 py-0.5 text-[8px] text-[#fcd571]">+6</span>
        </div>
      </div>
    );
  }
  if (kind === "search") {
    return (
      <div className="mx-auto w-full max-w-[230px] space-y-2">
        <div className="flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5">
          <span className="size-1.5 rounded-full bg-[#26a665]" />
          <div className="h-1.5 flex-1 rounded-full bg-white/20" />
        </div>
        {[92, 80, 71].map((score, i) => (
          <div key={i} className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5">
            <span className="grid size-5 place-items-center rounded-md bg-white/10 text-[8px] font-bold text-white/70">{i + 1}</span>
            <div className="h-1.5 flex-1 rounded-full bg-white/15" />
            <span className="text-[9px] font-semibold text-[#a6eac8]">{score}</span>
          </div>
        ))}
      </div>
    );
  }
  if (kind === "people") {
    return (
      <div className="mx-auto w-full max-w-[230px] space-y-2">
        {["Head of Product", "Founder & CEO"].map((role, i) => (
          <div key={i} className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 p-2">
            <span className={`size-7 rounded-full ${i === 0 ? "bg-[#f55b43]" : "bg-[#26a665]"}`} />
            <div className="flex-1">
              <div className="h-1.5 w-16 rounded-full bg-white/30" />
              <div className="mt-1 h-1 w-20 rounded-full bg-white/15" />
            </div>
            <span className="rounded-full bg-[#26a665]/20 px-2 py-0.5 text-[8px] font-semibold text-[#a6eac8]">@work</span>
          </div>
        ))}
      </div>
    );
  }
  if (kind === "send") {
    return (
      <div className="mx-auto w-full max-w-[230px] rounded-xl border border-white/15 bg-white/5 p-3">
        <div className="h-1.5 w-24 rounded-full bg-white/30" />
        <div className="mt-2.5 space-y-1.5">
          <div className="h-1.5 w-full rounded-full bg-white/12" />
          <div className="h-1.5 w-11/12 rounded-full bg-white/12" />
          <div className="h-1.5 w-3/4 rounded-full bg-white/12" />
        </div>
        <div className="mt-3 flex items-center justify-between rounded-lg border border-[#26a665]/30 bg-[#26a665]/10 px-2 py-1.5">
          <span className="flex items-center gap-1.5 text-[9px] text-[#a6eac8]">
            <span className="grid size-4 place-items-center rounded bg-[#26a665]/20 text-[7px]">PDF</span>
            resume.pdf
          </span>
          <span className="text-[9px] font-semibold text-[#7bdead]">Attached</span>
        </div>
      </div>
    );
  }
  return (
    <div className="mx-auto w-full max-w-[230px]">
      <div className="flex items-center gap-2">
        <span className="size-2 rounded-full bg-[#fcd571]" />
        <span className="text-[10px] text-white/60">Follow-up scheduled</span>
      </div>
      <div className="mt-2 rounded-xl border border-white/12 bg-white/5 p-3">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-semibold text-white/80">After a few days</span>
          <span className="rounded-full bg-[#fcd571]/20 px-2 py-0.5 text-[8px] font-semibold text-[#fcd571]">Auto</span>
        </div>
        <div className="mt-2 h-1.5 w-full rounded-full bg-white/12" />
        <div className="mt-1.5 h-1.5 w-2/3 rounded-full bg-white/12" />
        <div className="mt-2.5 flex items-center gap-1 text-[9px] text-[#a6eac8]">
          <span className="size-1.5 rounded-full bg-[#26a665]" /> Skipped if they reply
        </div>
      </div>
    </div>
  );
}

export function Chatbot({ signedIn = false }: { signedIn?: boolean }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("demo");
  const [slide, setSlide] = useState(0);
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 0,
      from: "bot",
      text: "Hi, I'm Ava 👋 I can walk you through ApplyEmail or answer questions about the flow. What would you like to know?"
    }
  ]);
  const [input, setInput] = useState("");
  const [typing, setTyping] = useState(false);
  const [streamingId, setStreamingId] = useState<number | null>(null);
  const [unread, setUnread] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const nextId = useRef(1);

  const slides = useMemo(() => DEMO_SLIDES, []);

  // Let other parts of the app open the assistant via this event.
  useEffect(() => {
    const openChat = () => {
      setOpen(true);
      setTab("chat");
      setUnread(0);
    };
    window.addEventListener("applyemail:open-chat", openChat);
    return () => window.removeEventListener("applyemail:open-chat", openChat);
  }, []);

  // Auto-advance the demo carousel like a short video.
  useEffect(() => {
    if (!open || tab !== "demo") return;
    const tick = window.setTimeout(() => {
      setSlide((current) => (current + 1) % slides.length);
    }, 5000);
    return () => window.clearTimeout(tick);
  }, [open, tab, slide, slides.length]);

  useEffect(() => {
    if (!open || tab !== "chat") return;
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, typing, open, tab]);

  function openPanel(nextTab: Tab) {
    setOpen(true);
    setTab(nextTab);
    setUnread(0);
  }

  function closePanel() {
    setOpen(false);
  }

  async function send(text: string) {
    const value = text.trim();
    if (!value || typing) return;
    const id = nextId.current++;
    const nextMessages: Message[] = [...messages, { id, from: "user", text: value }];
    setMessages(nextMessages);
    setInput("");
    setStreamingId(null);
    setTyping(true);
    const appendReply = (reply: string) => {
      const replyId = nextId.current++;
      setStreamingId(replyId);
      setMessages((current) => [...current, { id: replyId, from: "bot", text: reply }]);
    };
    try {
      const response = await fetch("/api/v1/assistant/chat", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: nextMessages.slice(-10).map((message) => ({
            role: message.from === "user" ? "user" : "assistant",
            content: message.text
          }))
        })
      });
      const data = await response.json().catch(() => null) as { reply?: string } | null;
      if (!response.ok || !data?.reply) throw new Error("offline");
      appendReply(data.reply);
    } catch {
      // Keep the guide useful even when the AI endpoint is unreachable.
      appendReply(answerFor(value));
    } finally {
      setTyping(false);
    }
  }

  const current = slides[slide];
  const hiddenRoute = !signedIn && (window.location.pathname === "/login" || window.location.pathname === "/signup");

  return (
    <>
      {open && !hiddenRoute && (
        <div className="chat-panel" role="dialog" aria-label="ApplyEmail assistant">
          {/* Header */}
          <div className="relative overflow-hidden bg-[#0e412f] px-4 pb-3 pt-3.5 text-white">
            <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-[#26a665]/50" aria-hidden="true" />
            <div className="pointer-events-none absolute -right-10 -top-16 size-32 rounded-full border border-[#26a665]/20" aria-hidden="true" />
            <div className="relative flex items-center gap-3">
              <LogoMark size={36} tone="light" className="shadow-lg" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold leading-tight">Ava · ApplyEmail guide</p>
                <p className="flex items-center gap-1.5 text-[11px] text-white/55">
                  <span className="size-1.5 rounded-full bg-[#26a665]" /> AI guide · ready to help
                </p>
              </div>
              <button
                type="button"
                onClick={closePanel}
                aria-label="Close assistant"
                className="grid size-10 shrink-0 place-items-center rounded-lg text-white/70 transition hover:bg-white/10 hover:text-white"
              >
                <Glyph icon={X} size={16} />
              </button>
            </div>
            <div className="relative mt-3 flex gap-1 rounded-lg bg-white/10 p-1">
              {(["demo", "chat"] as Tab[]).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setTab(value)}
                  className={`min-h-10 flex-1 rounded-md px-3 py-1.5 text-[12px] font-semibold transition ${
                    tab === value ? "bg-white text-[#2b2820] shadow-sm" : "text-white/70 hover:text-white"
                  }`}
                >
                  {value === "demo" ? "Product tour" : "Ask a question"}
                </button>
              ))}
            </div>
          </div>

          {tab === "demo" ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3.5">
              <div className="demo-frame p-4">
                <div className="demo-progress mb-3">
                  <i key={slide} />
                </div>
                <div key={slide} className="demo-step-enter">
                  <p className="text-[10px] font-semibold tracking-[.14em] text-white/45">{current.eyebrow}</p>
                  <h3 className={`mt-1.5 text-[17px] font-semibold leading-tight ${current.accent}`}>{current.title}</h3>
                  <p className="mt-1.5 text-[12px] leading-5 text-white/65">{current.body}</p>
                  <div className="mt-4">
                    <Visual kind={current.visual} />
                  </div>
                </div>
              </div>

              <div className="mt-3 flex items-center justify-between gap-2">
                <div className="flex gap-1.5">
                  {slides.map((_, index) => (
                    <button
                      key={index}
                      type="button"
                      aria-label={`Show step ${index + 1}`}
                      onClick={() => setSlide(index)}
                      className={`h-1.5 rounded-full transition-all ${
                        index === slide ? "w-5 bg-[#1e855b]" : "w-1.5 bg-[#d8d1c3] hover:bg-[#b7ae9d]"
                      }`}
                    />
                  ))}
                </div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSlide((s) => (s - 1 + slides.length) % slides.length)}
                    className="grid size-7 place-items-center rounded-lg border border-[#e6dfd2] text-[#6b6457] transition hover:bg-[#faf7f1]"
                    aria-label="Previous"
                  >
                    <Glyph icon={ChevronLeft} size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setSlide((s) => (s + 1) % slides.length)}
                    className="grid size-7 place-items-center rounded-lg border border-[#e6dfd2] text-[#6b6457] transition hover:bg-[#faf7f1]"
                    aria-label="Next"
                  >
                    <Glyph icon={ChevronRight} size={14} />
                  </button>
                </div>
              </div>

              <button type="button" onClick={() => openPanel("chat")} className="btn-primary mt-3 w-full !min-h-10 !rounded-xl !text-[13px]">
                Ask a question instead
              </button>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              <div ref={scrollRef} aria-live="polite" className="flex min-h-[180px] flex-1 flex-col gap-2.5 overflow-y-auto p-3.5">
                {messages.map((message) => (
                  <div key={message.id} className={`chat-bubble ${message.from === "bot" ? "chat-bubble-bot" : "chat-bubble-user"}`}>
                    {message.from === "bot" && message.id === streamingId ? (
                      <StreamingText
                        text={message.text}
                        active
                        msPerWord={22}
                        maxDurationMs={3600}
                        onComplete={() => {
                          setStreamingId(null);
                          scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
                        }}
                      />
                    ) : message.text}
                  </div>
                ))}
                {typing && (
                  <div className="chat-bubble chat-bubble-bot">
                    <StreamingStatus
                      lines={["Reading your question…", "Checking the ApplyEmail flow…", "Writing a clear answer…"]}
                      intervalMs={1400}
                      className="text-[12px] leading-5 text-neutral-600"
                    />
                  </div>
                )}
              </div>

              {messages.length <= 2 && (
                <div className="flex flex-wrap gap-1.5 px-3.5 pb-2">
                  {QUICK_REPLIES.map((reply) => (
                    <button
                      key={reply}
                      type="button"
                      onClick={() => send(reply)}
                      className="rounded-full border border-[#e6dfd2] bg-[#faf7f1] px-2.5 py-1 text-[11px] font-medium text-[#6b6457] transition hover:border-[#7bdead] hover:bg-[#ebf8f1] hover:text-[#1e855b]"
                    >
                      {reply}
                    </button>
                  ))}
                </div>
              )}

              <form
                className="flex items-center gap-2 border-t border-[#efe9dd] p-2.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  send(input);
                }}
              >
                <input
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  placeholder="Ask about the flow, emails, follow-ups…"
                  className="h-9 min-w-0 flex-1 rounded-lg border border-[#e6dfd2] bg-[#faf7f1] px-3 text-[12px] text-[#2b2820] outline-none transition focus:border-[#26a665] focus:bg-white focus:ring-4 focus:ring-[#dbf4e7]"
                  aria-label="Type your question"
                />
                <button
                  type="submit"
                  disabled={!input.trim() || typing}
                  className="grid size-9 shrink-0 place-items-center rounded-lg bg-[#1e855b] text-white transition hover:brightness-110 disabled:opacity-40"
                  aria-label="Send"
                >
                  <Glyph icon={Send} size={16} />
                </button>
              </form>
            </div>
          )}
        </div>
      )}

      {!signedIn && !hiddenRoute && (
        <button
          type="button"
          onClick={() => (open ? closePanel() : openPanel("chat"))}
          className="chat-launcher"
          aria-label={open ? "Close assistant" : "Open ApplyEmail assistant"}
          aria-expanded={open}
        >
          {open ? (
            <Glyph icon={X} size={22} />
          ) : (
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H9l-4 4v-4.2A2.5 2.5 0 0 1 4 13.5v-8Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /><circle cx="9" cy="9.5" r="1.1" fill="currentColor" /><circle cx="12.5" cy="9.5" r="1.1" fill="currentColor" /><circle cx="16" cy="9.5" r="1.1" fill="currentColor" /></svg>
          )}
          {!open && unread > 0 && <span className="chat-badge">{unread}</span>}
        </button>
      )}
    </>
  );
}
