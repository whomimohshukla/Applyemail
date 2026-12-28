import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent
} from "react";
import { companyLogoCdnUrl } from "../components/CompanyLogo.js";
import { TourVideo } from "../components/TourVideo.js";
import { Glyph } from "../components/Glyph.js";
import { SiteHeader } from "../components/SiteHeader.js";
import { LogoMark, Wordmark } from "../components/Logo.js";
import {
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Briefcase,
  Building2,
  Check,
  ClipboardList,
  Clock,
  Code2,
  FileText,
  Globe,
  GraduationCap,
  HeartHandshake,
  Laptop,
  Mail,
  Megaphone,
  PenTool,
  Play,
  Reply,
  Search,
  Send,
  ShieldCheck,
  Shuffle,
  Sparkles,
  Target,
  Users,
  X
} from "lucide-react";

const heroAudienceWords = [
  "job seekers",
  "career switchers",
  "new grads",
  "engineers",
  "product designers",
  "product managers",
  "data analysts",
  "freelancers",
  "returners"
];

const heroSparks = [
  { x: 7, y: 26, size: 3, dur: 12, delay: 0 },
  { x: 15, y: 68, size: 4, dur: 15, delay: -3 },
  { x: 23, y: 44, size: 2, dur: 10, delay: -6 },
  { x: 34, y: 18, size: 3, dur: 14, delay: -2 },
  { x: 42, y: 79, size: 2, dur: 13, delay: -8 },
  { x: 51, y: 36, size: 4, dur: 16, delay: -5 },
  { x: 59, y: 63, size: 3, dur: 11, delay: -9 },
  { x: 67, y: 22, size: 2, dur: 15, delay: -4 },
  { x: 74, y: 74, size: 3, dur: 12, delay: -7 },
  { x: 82, y: 41, size: 4, dur: 17, delay: -1 },
  { x: 89, y: 58, size: 2, dur: 13, delay: -6 },
  { x: 94, y: 30, size: 3, dur: 14, delay: -10 }
];

const personas = [
  {
    icon: Briefcase,
    title: "Job seekers",
    copy: "A shortlist matched to what you've actually done — not a pile of keyword hits.",
    tag: "Focused search"
  },
  {
    icon: Shuffle,
    title: "Career switchers",
    copy: "Translate your experience into the companies and roles where it transfers.",
    tag: "Transferable skills"
  },
  {
    icon: GraduationCap,
    title: "New grads",
    copy: "Find teams that hire early-career builders, with real people you can reach.",
    tag: "First role"
  },
  {
    icon: Code2,
    title: "Engineers",
    copy: "Surface product teams whose stack and craft bar line up with your work.",
    tag: "Craft-led"
  },
  {
    icon: PenTool,
    title: "Product designers",
    copy: "Find design-led companies and the design leaders who own the work.",
    tag: "Portfolio-led"
  },
  {
    icon: ClipboardList,
    title: "Product managers",
    copy: "Match on the problems you've shipped, not just the title on your resume.",
    tag: "Problem-led"
  },
  {
    icon: BarChart3,
    title: "Data analysts",
    copy: "Companies with real data teams, and the hiring signals that matter.",
    tag: "Data teams"
  },
  {
    icon: Laptop,
    title: "Freelancers",
    copy: "Warm, specific outreach for studios, agencies and product teams.",
    tag: "Client work"
  },
  {
    icon: HeartHandshake,
    title: "Returning to work",
    copy: "A calm way back in: fewer, better companies and a note that explains the gap.",
    tag: "Returnship"
  }
];

const logoCompanies = [
  { slug: "stripe", name: "Stripe" },
  { slug: "notion", name: "Notion" },
  { slug: "linear", name: "Linear" },
  { slug: "figma", name: "Figma" },
  { slug: "vercel", name: "Vercel" },
  { slug: "shopify", name: "Shopify" },
  { slug: "atlassian", name: "Atlassian" },
  { slug: "razorpay", name: "Razorpay" },
  { slug: "zoho", name: "Zoho" },
  { slug: "swiggy", name: "Swiggy" },
  { slug: "zomato", name: "Zomato" },
  { slug: "postman", name: "Postman" },
  { slug: "github", name: "GitHub" },
  { slug: "cloudflare", name: "Cloudflare" },
  { slug: "supabase", name: "Supabase" },
  { slug: "framer", name: "Framer" },
  { slug: "phonepe", name: "PhonePe" },
  { slug: "paytm", name: "Paytm" },
  { slug: "tcs", name: "TCS" },
  { slug: "infosys", name: "Infosys" },
  { slug: "upwork", name: "Upwork" },
  { slug: "fiverr", name: "Fiverr" },
  { slug: "airbnb", name: "Airbnb" },
  { slug: "spotify", name: "Spotify" }
];

const companyMatches = [
  {
    slug: "stripe",
    name: "Stripe",
    sector: "Fintech",
    location: "Bengaluru · Remote",
    stage: "Growth",
    hiring: "Backend, risk",
    fit: 94,
    why: "Your reconciliation and payments work maps directly to their risk platform.",
    source: "stripe.com/careers"
  },
  {
    slug: "linear",
    name: "Linear",
    sector: "Product tooling",
    location: "Remote-first",
    stage: "Growth",
    hiring: "Product design",
    fit: 91,
    why: "You've shipped calm, keyboard-first product surfaces — close to their craft bar.",
    source: "linear.app/careers"
  },
  {
    slug: "razorpay",
    name: "Razorpay",
    sector: "Fintech",
    location: "Bengaluru",
    stage: "Series F",
    hiring: "Platform, growth",
    fit: 89,
    why: "Your GST invoicing project mirrors their merchant payments pipeline.",
    source: "razorpay.com/jobs"
  },
  {
    slug: "figma",
    name: "Figma",
    sector: "Design tools",
    location: "Remote · SF",
    stage: "Late stage",
    hiring: "Design systems",
    fit: 88,
    why: "Your component library and design-token work is the exact surface they hire for.",
    source: "figma.com/careers"
  },
  {
    slug: "zoho",
    name: "Zoho",
    sector: "SaaS",
    location: "Chennai",
    stage: "Bootstrapped",
    hiring: "Engineering",
    fit: 86,
    why: "Your full-stack work in a lean team fits their build-and-own culture.",
    source: "zoho.com/careers"
  },
  {
    slug: "swiggy",
    name: "Swiggy",
    sector: "Consumer",
    location: "Bengaluru",
    stage: "Public",
    hiring: "Data, operations",
    fit: 84,
    why: "Your marketplace analytics maps to their dispatch and demand teams.",
    source: "swiggy.com/careers"
  }
];

const features = [
  {
    icon: Building2,
    kicker: "Discover",
    title: "Public Company Feed",
    copy: "A shared stream of real companies stored from YC, Remotive, Arbeitnow, SEC EDGAR Form D and careers-page job postings. Browse everything, filter by company type, Hiring, Funding or Remote, and search any company.",
    points: [
      "Refreshes only when you ask — stored companies load instantly",
      "Infinite scroll — save any company to your workspace",
      "Anonymous, rounded “verified by people” counts"
    ]
  },
  {
    icon: FileText,
    kicker: "Profile",
    title: "Resume to search-ready profile",
    copy: "Upload a PDF or DOCX resume and review the extracted profile — headline, skills, roles, projects and achievements. Edit anything before it powers your matches, drafts and search preferences.",
    points: [
      "PDF or DOCX up to 8 MB",
      "Editable profile and saved default filters"
    ]
  },
  {
    icon: Search,
    kicker: "Research",
    title: "Evidence-backed shortlist",
    copy: "The research agent searches live public sources and returns companies matched to your experience, with a fit score, fit explanation, hiring signals, team details and links to the evidence. Filter by industry, location, team size or remote-friendly.",
    points: [
      "10+ matches when evidence supports it",
      "Thin evidence means fewer matches — never invented ones"
    ]
  },
  {
    icon: Target,
    kicker: "Lead Finder",
    title: "Research from a link or a name",
    copy: "Paste a LinkedIn person or company URL, a company website, a person's name or a company name. ApplyEmail resolves the real company, gathers public evidence and ranks the best-fit people to contact.",
    points: [
      "Works on every plan, no resume required",
      "Save ranked people straight to Contacts"
    ]
  },
  {
    icon: Users,
    kicker: "People",
    title: "Decision-makers, not generic inboxes",
    copy: "Discover named founders, executives, recruiters and senior team members from public sources. On Starter and Pro, verified work emails and phone numbers are resolved for you in a searchable contacts directory.",
    points: [
      "Verified work emails and phone numbers on paid plans",
      "Primary-email choice and LinkedIn lookup"
    ]
  },
  {
    icon: PenTool,
    kicker: "Writing",
    title: "Persona-aware email drafts",
    copy: "Every draft is grounded in your resume and the company's actual work — and written for the recipient's real role. Founders, founding engineers, recruiters, senior peers and other teams each get a different, relevant angle.",
    points: [
      "Override the recipient type when you know better",
      "Tone, length and custom polish instructions"
    ]
  },
  {
    icon: Send,
    kicker: "Quick Send",
    title: "Turn any post into an email",
    copy: "Paste a job post, LinkedIn post, DM or email thread. Any email address or phone number is extracted exactly as written, the company is verified with live evidence, and a short, post-specific email is drafted for you.",
    points: [
      "Contact details are never invented",
      "Opens a WhatsApp chat when a phone number is present"
    ]
  },
  {
    icon: ShieldCheck,
    kicker: "Sending",
    title: "Reviewed, then sent from your Gmail",
    copy: "Connect your own Gmail through Google OAuth. You see the recipient, subject, body and attached resume before anything sends — nothing goes out in the background, and expired or revoked access is surfaced so you can reconnect.",
    points: [
      "Confirm-before-send in every flow",
      "Resume attached automatically; facts and links checked"
    ]
  },
  {
    icon: Reply,
    kicker: "Follow-up",
    title: "Follow-ups that stop on reply",
    copy: "One polite follow-up is scheduled per sent email — 4 days after a direct or Quick Send email, 7 days for campaigns. The moment a Gmail reply is detected it is cancelled automatically.",
    points: [
      "Replies inbox with threads and AI reply drafts",
      "Edit, send, reschedule or cancel from one place"
    ]
  },
  {
    icon: Megaphone,
    kicker: "Campaigns",
    title: "One company or a whole list",
    copy: "Build a campaign for one company's shortlist, or paste a bulk email list across companies. Each recipient gets an editable draft — with {{companyName}} personalization in bulk mode — and you control every send.",
    points: [
      "Test emails, send delays and pause / resume / cancel",
      "Per-recipient drafts, follow-up schedule and stats"
    ]
  },
  {
    icon: ClipboardList,
    kicker: "Records",
    title: "Every send, in one searchable record",
    copy: "Search your sent history with full message view, reply state and follow-up status. The All details register keeps every sent email — person, company, contact details, subject, resume and campaign — in one flat table.",
    points: [
      "Export to CSV, PDF and Word (DOCX)",
      "Owner attribution on PDF and Word exports"
    ]
  },
  {
    icon: Sparkles,
    kicker: "Assistant",
    title: "Ava, the product assistant",
    copy: "Ask Ava how ApplyEmail works, what a plan includes or how to shape your search. Answers come from current product facts and your profile — like keeping the product tour one message away.",
    points: [
      "Signed-in assistant chat, rate limited and private",
      "Explains plans, research, writing and follow-ups"
    ]
  }
];

const loopSteps = [
  {
    number: "01",
    icon: Globe,
    title: "Start with the feed or your resume",
    copy: "Browse the public Company Feed for fresh hiring, funding and remote signals, or upload your resume (PDF or DOCX) and review the extracted profile. Then describe the companies you want to meet.",
    detail: "Company Feed · PDF or DOCX · editable profile",
    iconBg: "#dff5e9",
    iconFg: "#1e855b"
  },
  {
    number: "02",
    icon: Search,
    title: "Get a sourced shortlist",
    copy: "A research agent searches live public sources and returns companies matched to your experience, with fit explanations, hiring signals and links to the evidence behind each one. Lead Finder works from a link or name too.",
    detail: "10+ matches when evidence supports it",
    iconBg: "#fde0db",
    iconFg: "#a72a17"
  },
  {
    number: "03",
    icon: Users,
    title: "Reach the right person",
    copy: "Open a match to find founders, executives, recruiters and senior team members from public sources. On Starter and Pro, verified work emails and phone numbers are resolved in your searchable Contacts directory.",
    detail: "Decision-makers, not generic inboxes",
    iconBg: "#fceecd",
    iconFg: "#947015"
  },
  {
    number: "04",
    icon: Send,
    title: "Write once, send, follow up",
    copy: "Review a persona-aware email grounded in your resume and that company's work, attach your resume, and send from your own Gmail. Use Quick Send or campaigns, then let the follow-up go out only if nobody replies.",
    detail: "Nothing sends without your approval",
    iconBg: "#d5f2e3",
    iconFg: "#186b46"
  }
];

const flowRail = ["Feed", "Resume", "Research", "Outreach", "Follow-up"];

const plans = [
  {
    name: "Free",
    price: "₹0",
    cadence: "forever",
    summary: "For a first, focused search.",
    features: [
      "Public Company Feed access",
      "3 company searches each month",
      "Sourced matches with fit explanations",
      "Hiring signals and company details",
      "Public people discovery",
      "Draft preview in the workspace"
    ],
    cta: "Start free",
    featured: false
  },
  {
    name: "Starter",
    price: "₹249",
    cadence: "per month",
    summary: "For an active, thoughtful search.",
    features: [
      "30 company searches each month",
      "Everything in Free",
      "Verified work emails and phone numbers",
      "Persona-aware drafts with tone and polish",
      "Quick Send + Gmail sending",
      "Automatic follow-ups and campaigns"
    ],
    cta: "Choose Starter",
    featured: true
  },
  {
    name: "Pro",
    price: "₹499",
    cadence: "per month",
    summary: "For a wide, sustained search.",
    features: [
      "100 company searches each month",
      "Everything in Starter",
      "Higher monthly search allowance",
      "Full sent history and follow-up inbox",
      "Priority for larger outreach runs"
    ],
    cta: "Choose Pro",
    featured: false
  }
];

const faqs = [
  {
    q: "Is ApplyEmail a bulk cold-email tool?",
    a: "No. It is a research-first workspace. Companies and people are grounded in public evidence, and every email is written for one person at one company. You review the recipient, subject, body and resume before anything sends — even in campaigns."
  },
  {
    q: "What is the public Company Feed?",
    a: "A shared feed of real companies stored from public sources — YC, Remotive, Arbeitnow, SEC EDGAR Form D and careers-page job postings — and refreshed only when you ask, so stored companies load instantly. Filter by company type, All, Hiring, Funding or Remote, search any company, save it to your workspace, or add an anonymous verification. Verification counts only appear in rounded ranges and never show your name; you can opt out in Settings."
  },
  {
    q: "Where do the companies and people come from?",
    a: "Public web sources and professional profiles. Every research match includes links to the evidence behind it, and hiring signals should always be checked at the source before you act on them. When the evidence is thin, ApplyEmail returns fewer matches rather than inventing companies."
  },
  {
    q: "Does it send from my email?",
    a: "Yes — from your own connected Gmail, with your resume attached, and only after you confirm the recipient, subject, body and resume. ApplyEmail never sends in the background without your approval."
  },
  {
    q: "How does persona-aware drafting work?",
    a: "ApplyEmail detects the recipient's role and angles the email accordingly: founders and founding engineers get an ownership-focused note, recruiters get fit and availability, senior engineers and product peers get proof-of-work. You can override the recipient type, add polish instructions, and edit every line. Facts, contact details, links, sign-off and resume attachment are checked before sending."
  },
  {
    q: "What is Quick Send?",
    a: "Paste a job post, LinkedIn post, DM or email thread. ApplyEmail extracts any email address or phone number exactly as written, verifies the company with live evidence, and drafts a short email for that post. You can attach your resume, send from Gmail, or open a WhatsApp chat when a phone number is present."
  },
  {
    q: "What happens when someone replies?",
    a: "The reply lands in your Follow-ups inbox and the scheduled follow-up is cancelled automatically. AI can draft a response, but you still edit and approve it before it goes out from the same thread."
  },
  {
    q: "Can I run campaigns or a bulk email list?",
    a: "Yes. Build a campaign for one company or paste a bulk email list across companies. Each recipient gets an editable draft (with {{companyName}} personalization in bulk mode), plus test emails, send delays, pause/resume/cancel controls, follow-ups and stats. You still confirm before anything is sent."
  },
  {
    q: "Do I need a paid plan?",
    a: "Free includes the public Company Feed, 3 company searches a month, sourced matches and public people discovery. Starter and Pro unlock verified work emails and phone numbers, persona-aware drafts, Quick Send, Gmail sending, campaigns, automatic follow-ups and the Contacts directory. Pro adds a larger allowance and the full sent and follow-up workspace."
  },
  {
    q: "Can I use it without a resume?",
    a: "Yes. The Company Feed and Lead Finder work without a resume — paste a link, company or person name and research from there. Adding a resume improves fit ranking and lets ApplyEmail write a personal draft grounded in your actual experience."
  },
  {
    q: "Is it useful for a career switch or a return after a break?",
    a: "Yes. You describe the work you want next, and the research maps your existing experience onto companies where it transfers. The draft explains the switch or the gap in your own words, and you approve it before it sends."
  }
];

function CompanyLogo({ slug, name }: { slug: string; name: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className="lp-logo-fallback" aria-hidden="true">
        {name.slice(0, 1).toUpperCase()}
      </span>
    );
  }
  return (
    <img
      src={`https://cdn.simpleicons.org/${slug}`}
      alt=""
      aria-hidden="true"
      loading="lazy"
      decoding="async"
      width={20}
      height={20}
      className="lp-logo-img"
      onError={() => setFailed(true)}
    />
  );
}

export function HomePage({ navigate }: { navigate: (path: string) => void }) {
  const [heroWord, setHeroWord] = useState("");
  const tourVideoRef = useRef<HTMLVideoElement | null>(null);
  const visualRef = useRef<HTMLDivElement | null>(null);
  const heroRef = useRef<HTMLElement | null>(null);

  // Scroll to the product-tour video and start it from the beginning. Called
  // directly from the hero/nav clicks so playback begins inside a user
  // gesture, even if a browser blocked muted autoplay.
  function watchTour() {
    const section = document.getElementById("preview");
    const video = tourVideoRef.current;
    if (!section || !video) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    section.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    video.muted = true;
    try {
      video.currentTime = 0;
    } catch {
      // Metadata may not be ready yet; play() will still queue.
    }
    const start = () => {
      const attempt = video.play();
      if (attempt) void attempt.catch(() => undefined);
    };
    start();
    if (!reduceMotion) window.setTimeout(start, 650);
  }

  // Cursive typewriter under the headline: hand-types each audience, holds it,
  // deletes it, and moves to the next.
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setHeroWord(heroAudienceWords[0]);
      return;
    }
    let wordIndex = 0;
    let char = 0;
    let deleting = false;
    let timer = 0;
    const tick = () => {
      const word = heroAudienceWords[wordIndex];
      if (!deleting) {
        char += 1;
        setHeroWord(word.slice(0, char));
        if (char >= word.length) {
          deleting = true;
          timer = window.setTimeout(tick, 1900);
          return;
        }
        timer = window.setTimeout(tick, 74);
      } else {
        char -= 1;
        setHeroWord(word.slice(0, char));
        if (char <= 0) {
          deleting = false;
          wordIndex = (wordIndex + 1) % heroAudienceWords.length;
          timer = window.setTimeout(tick, 360);
        } else {
          timer = window.setTimeout(tick, 30);
        }
      }
    };
    timer = window.setTimeout(tick, 1000);
    return () => window.clearTimeout(timer);
  }, []);

  // Subtle 3D tilt on the product-preview card while the pointer moves.
  function onVisualTilt(event: ReactMouseEvent<HTMLDivElement>) {
    const element = visualRef.current;
    if (!element || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (!window.matchMedia("(pointer: fine)").matches) return;
    const rect = element.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width - 0.5;
    const y = (event.clientY - rect.top) / rect.height - 0.5;
    element.style.transform = `perspective(1200px) rotateX(${(-y * 3.2).toFixed(2)}deg) rotateY(${(x * 4.2).toFixed(2)}deg)`;
  }

  function resetVisualTilt() {
    if (visualRef.current) visualRef.current.style.transform = "perspective(1200px)";
  }

  // Gentle parallax: background layers drift a few pixels with the pointer,
  // each at its own depth, smoothed by a transition on the layers.
  function onHeroParallax(event: ReactMouseEvent<HTMLElement>) {
    const root = heroRef.current;
    if (
      !root ||
      !window.matchMedia("(pointer: fine)").matches ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) return;
    const rect = root.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width - 0.5;
    const y = (event.clientY - rect.top) / rect.height - 0.5;
    root.querySelectorAll<HTMLElement>("[data-depth]").forEach((layer) => {
      const depth = Number(layer.dataset.depth || 0);
      layer.style.transform = `translate3d(${(x * depth).toFixed(1)}px, ${(y * depth).toFixed(1)}px, 0)`;
    });
  }

  function resetHeroParallax() {
    heroRef.current?.querySelectorAll<HTMLElement>("[data-depth]").forEach((layer) => {
      layer.style.transform = "";
    });
  }

  return (
    <main className="lp-page">
      <SiteHeader onWatchTour={watchTour} />

      {/* ---------------------------------------------------------------- Hero */}
      <section
        ref={heroRef}
        onMouseMove={onHeroParallax}
        onMouseLeave={resetHeroParallax}
        className="lp-hero"
      >
        <div className="lp-aurora" aria-hidden="true">
          <span />
          <span />
        </div>
        <div className="lp-hero-grid" aria-hidden="true" />
        <div className="lp-grain" aria-hidden="true" />
        <div className="lp-sparks" aria-hidden="true">
          {heroSparks.map((spark, index) => (
            <span
              key={index}
              className="lp-spark"
              style={
                {
                  left: `${spark.x}%`,
                  top: `${spark.y}%`,
                  "--spark-size": `${spark.size}px`,
                  "--spark-dur": `${spark.dur}s`,
                  "--spark-delay": `${spark.delay}s`
                } as CSSProperties
              }
            />
          ))}
        </div>
        <div className="lp-blob lp-blob-sage" data-depth="18" aria-hidden="true" />
        <div className="lp-blob lp-blob-apricot" data-depth="-26" aria-hidden="true" />
        <div className="lp-blob lp-blob-butter" data-depth="12" aria-hidden="true" />
        <div className="lp-ring-wrap" aria-hidden="true">
          <span className="lp-ring lp-ring-a" />
          <span className="lp-ring lp-ring-b" />
        </div>

        <div className="lp-shell lp-hero-inner">
          <div className="lp-hero-copy">
            <span className="lp-pill lp-rise">
              <span className="lp-avatar-stack" aria-hidden="true">
                <span style={{ background: "#d5f2e3", color: "#1e855b" }}>JS</span>
                <span style={{ background: "#fde0db", color: "#a72a17" }}>CS</span>
                <span style={{ background: "#fceecd", color: "#947015" }}>NG</span>
                <span style={{ background: "#dcf3e8", color: "#218a5f" }}>+6</span>
              </span>
              Public Company Feed · research-first · human-approved
            </span>

            <h1 className="lp-display lp-hero-title lp-rise" style={{ "--lp-delay": "70ms" } as CSSProperties}>
              Find companies worth knowing.
              <span className="block">Reach the people who decide.</span>
            </h1>

            <p className="lp-hero-for lp-rise" style={{ "--lp-delay": "120ms" } as CSSProperties}>
              <span className="lp-hero-for-label">Built for</span>{" "}
              <span className="lp-rotate" aria-hidden="true">
                {heroWord || "\u00A0"}
                <span className="type-cursor" />
              </span>
              <span className="sr-only">every kind of job search</span>
            </p>

            <p className="lp-hero-sub lp-rise" style={{ "--lp-delay": "170ms" } as CSSProperties}>
              Explore a live public Company Feed, turn your resume into an evidence-backed
              shortlist, find the people worth writing to, and draft a persona-aware email
              grounded in your work. Send from your own Gmail — with Quick Send, campaigns and
              follow-ups that stop the moment someone replies.
            </p>

            <div className="lp-hero-actions lp-rise" style={{ "--lp-delay": "230ms" } as CSSProperties}>
              <button type="button" onClick={() => navigate("/signup")} className="lp-btn lp-btn-primary group">
                Get started
                <ArrowRight size={16} className="transition-transform duration-200 group-hover:translate-x-1" />
              </button>
              <button type="button" onClick={watchTour} className="lp-btn lp-btn-ghost group">
                <span className="lp-play-dot">
                  <Play size={10} fill="currentColor" strokeWidth={0} />
                </span>
                Watch the 2-min tour
              </button>
            </div>

            <ul className="lp-hero-proof lp-rise" style={{ "--lp-delay": "290ms" } as CSSProperties}>
              <li>Free · 3 searches a month</li>
              <li>Company Feed included</li>
              <li>Sends from your Gmail</li>
            </ul>
          </div>

          {/* Product preview built from real UI ideas, not a stock screenshot. */}
          <div
            ref={visualRef}
            onMouseMove={onVisualTilt}
            onMouseLeave={resetVisualTilt}
            className="lp-visual lp-rise"
            style={{ "--lp-delay": "160ms" } as CSSProperties}
            aria-hidden="true"
          >
            <div className="lp-visual-halo" />
            <div className="lp-window">
              <div className="lp-window-bar">
                <span className="lp-window-dots">
                  <span style={{ background: "#f55b43" }} />
                  <span style={{ background: "#fcd571" }} />
                  <span style={{ background: "#26a665" }} />
                </span>
                <span className="lp-window-url">applyemail.app/companies</span>
                <span className="lp-window-live">
                  <span className="lp-live-dot" /> live research
                </span>
              </div>

              <div className="lp-window-body">
                <div className="lp-mini-head">
                  <div>
                    <p className="lp-mini-eyebrow">COMPANIES</p>
                    <p className="lp-mini-title">Your shortlist</p>
                  </div>
                  <span className="lp-mini-count">12 matches</span>
                </div>

                <div className="lp-match">
                  <span className="lp-match-logo is-real">
                    <img
                      src={companyLogoCdnUrl("https://www.google.com/s2/favicons?domain=getflex.com&sz=128")}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      width={28}
                      height={28}
                    />
                  </span>
                  <div className="lp-match-info">
                    <p className="lp-match-name">
                      Flex
                      <span className="lp-match-badge is-score">Top match</span>
                    </p>
                    <p className="lp-match-meta">PropTech / Fintech · Miami, FL</p>
                  </div>
                  <span className="lp-fit">
                    87<span>/100</span>
                  </span>
                </div>

                <div className="lp-fit-bar" aria-hidden="true">
                  <span style={{ width: "87%" }} />
                </div>

                <p className="lp-why">
                  <span>Why it fits</span> Builds a renter-facing payments platform — a strong match
                  for a full-stack engineer who can own product features end to end.
                </p>
                <div className="lp-tags">
                  <span className="lp-tag-sage">Remote friendly</span>
                  <span>B2B2C payments</span>
                  <span className="lp-tag-hiring">Hiring signal</span>
                </div>

                <div className="lp-people">
                  <p className="lp-people-label">PEOPLE WORTH CONTACTING</p>
                  <div className="lp-person">
                    <span className="lp-avatar is-sage">PM</span>
                    <div className="lp-person-info">
                      <p className="lp-person-name">Product Engineering Lead</p>
                      <p className="lp-person-role">Decision-maker · Flex</p>
                    </div>
                    <span className="lp-verified">
                      <Check size={9} strokeWidth={3} /> Verified
                    </span>
                  </div>
                  <div className="lp-email-row">
                    <Mail size={12} />
                    <span>Verified work email ready</span>
                    <span className="lp-send-chip">
                      <Send size={9} /> Draft email
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="lp-float lp-float-a">
              <span className="lp-float-icon lp-float-icon-sage">
                <Check size={12} strokeWidth={3} />
              </span>
              <span>
                <strong>Reply received</strong>
                <em>follow-up cancelled</em>
              </span>
            </div>
            <div className="lp-float lp-float-b">
              <span className="lp-float-icon lp-float-icon-apricot">
                <Clock size={12} />
              </span>
              <span>
                <strong>Follow-up scheduled</strong>
                <em>in 4 days, only if silent</em>
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* ------------------------------------------------------- Logo proof bar */}
      <section className="lp-proof-strip" aria-label="Companies sourced in real searches">
        <div className="lp-shell lp-proof-inner">
          <p className="lp-proof-label">
            <Sparkles size={11} aria-hidden="true" /> Sourced in real searches
          </p>
          <div className="lp-logo-marquee">
            <div className="lp-logo-track">
              {[...logoCompanies, ...logoCompanies].map((company, index) => (
                <span key={`${company.slug}-${index}`} className="lp-logo-item">
                  <CompanyLogo slug={company.slug} name={company.name} />
                  <span>{company.name}</span>
                </span>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------------------- Tour */}
      <section id="preview" data-reveal className="lp-section lp-tour">
        <div className="lp-tour-glow" aria-hidden="true" />
        <div className="lp-shell">
          <div className="lp-section-head lp-section-head-center">
            <p className="lp-eyebrow">Product tour</p>
            <h2 className="lp-display lp-section-title">Two minutes, from resume to follow-up.</h2>
            <p className="lp-section-sub">
              Watch a real search, a real shortlist, and a real email being written, reviewed and sent.
              No signup needed.
            </p>
          </div>

          <div className="lp-tour-frame" data-reveal>
            <div className="lp-video-card group">
              <div className="lp-video-card-head">
                <div className="lp-video-card-label">
                  <span className="lp-video-card-dot" aria-hidden="true" />
                  <span className="lp-video-card-title">Product walkthrough</span>
                </div>
                <span className="lp-video-card-time">2 min</span>
              </div>

              <div className="lp-video-card-media">
                <TourVideo
                  src="/videos/applyemail-tour.mp4"
                  poster="/videos/applyemail-tour-poster.png"
                  videoRef={tourVideoRef}
                />
              </div>
            </div>
            <p className="lp-tour-caption">Search, shortlist, write, send — in one flow.</p>
          </div>
        </div>
      </section>

      {/* ------------------------------------------------------------ Features */}
      <section id="features" data-reveal className="lp-section lp-features">
        <div className="lp-shell">
          <div className="lp-section-head lp-section-head-center">
            <p className="lp-eyebrow">All features</p>
            <h2 className="lp-display lp-section-title">
              Everything from discovery to <em>follow-up.</em>
            </h2>
            <p className="lp-section-sub">
              One workspace replaces the job board, the research tabs, the writing doc and the
              follow-up reminder. Here is exactly what is inside — and what each part does.
            </p>
          </div>

          <div className="lp-feature-grid">
            {features.map((feature, index) => (
              <article
                key={feature.title}
                data-reveal
                style={{ "--reveal-delay": `${(index % 3) * 45}ms` } as CSSProperties}
                className="lp-feature"
              >
                <div className="lp-feature-top">
                  <span className="lp-feature-icon">
                    <Glyph icon={feature.icon} size={18} />
                  </span>
                  <span className="lp-feature-kicker">{feature.kicker}</span>
                </div>
                <h3 className="lp-feature-title">{feature.title}</h3>
                <p className="lp-feature-copy">{feature.copy}</p>
                <ul className="lp-feature-points">
                  {feature.points.map((point) => (
                    <li key={point}>
                      <Check size={11} strokeWidth={3} aria-hidden="true" />
                      <span>{point}</span>
                    </li>
                  ))}
                </ul>
              </article>
            ))}
          </div>

          <p className="lp-personas-note lp-features-note">
            Every plan includes the public Company Feed and research workspace.{" "}
            <button type="button" onClick={() => navigate("/signup")}>
              Create your free account <ArrowRight size={12} />
            </button>
          </p>
        </div>
      </section>

      {/* ----------------------------------------------------------- Personas */}
      <section id="for-you" data-reveal className="lp-section lp-personas">
        <div className="lp-shell">
          <div className="lp-section-head lp-section-head-center">
            <p className="lp-eyebrow">Who it's for</p>
            <h2 className="lp-display lp-section-title">
              Built for your kind of <em>search.</em>
            </h2>
            <p className="lp-section-sub">
              First job, next role, a switch, a return, or a freelance practice — the same loop adapts
              to where you are.
            </p>
          </div>

          <div className="lp-persona-grid">
            {personas.map((persona, index) => (
              <article
                key={persona.title}
                data-reveal
                style={{ "--reveal-delay": `${index * 45}ms` } as CSSProperties}
                className="lp-persona"
              >
                <span className="lp-persona-icon">
                  <Glyph icon={persona.icon} size={17} />
                </span>
                <div className="lp-persona-body">
                  <h3 className="lp-persona-title">{persona.title}</h3>
                  <p className="lp-persona-copy">{persona.copy}</p>
                </div>
                <span className="lp-persona-tag">{persona.tag}</span>
              </article>
            ))}
          </div>

          <p className="lp-personas-note">
            Every plan starts with the same research-first loop.{" "}
            <button type="button" onClick={watchTour}>
              See it in the tour <ArrowRight size={12} />
            </button>
          </p>
        </div>
      </section>

      {/* --------------------------------------------------------- Companies */}
      <section id="companies" data-reveal className="lp-section lp-companies">
        <div className="lp-shell">
          <div className="lp-section-head">
            <p className="lp-eyebrow">Sourced companies</p>
            <h2 className="lp-display lp-section-title">
              Real companies. <em>Real evidence.</em>
            </h2>
            <p className="lp-section-sub">
              A sample shortlist from a demo workspace. Each card carries the fit reasoning, hiring
              signal and source you'd see in the app.
            </p>
          </div>

          <div className="lp-company-grid">
            {companyMatches.map((company, index) => (
              <article
                key={company.name}
                data-reveal
                style={{ "--reveal-delay": `${index * 55}ms` } as CSSProperties}
                className="lp-company"
              >
                <div className="lp-company-top">
                  <span className="lp-company-logo">
                    <CompanyLogo slug={company.slug} name={company.name} />
                  </span>
                  <span className="lp-company-fit">
                    {company.fit}
                    <span>/100</span>
                  </span>
                </div>
                <h3 className="lp-company-name">{company.name}</h3>
                <p className="lp-company-meta">
                  {company.sector} · {company.location}
                </p>
                <div className="lp-company-tags">
                  <span>{company.stage}</span>
                  <span className="lp-company-hiring">
                    <span className="lp-live-dot" aria-hidden="true" /> {company.hiring}
                  </span>
                </div>
                <p className="lp-company-why">
                  <span>Why it fits</span> {company.why}
                </p>
                <div className="lp-company-foot">
                  <span className="lp-company-source">Source · {company.source}</span>
                  <span className="lp-company-arrow" aria-hidden="true">
                    <ArrowUpRight size={13} />
                  </span>
                </div>
              </article>
            ))}
          </div>

          <p className="lp-companies-note">
            Illustrative matches from a demo workspace. Company names and logos belong to their owners.
          </p>
        </div>
      </section>

      {/* ---------------------------------------------------------------- Loop */}
      <section id="how-it-works" data-reveal className="lp-section lp-loop">
        <div className="lp-shell">
          <div className="lp-section-head">
            <p className="lp-eyebrow">How it works</p>
            <h2 className="lp-display lp-section-title">
              One loop. <em>No dead ends.</em>
            </h2>
            <p className="lp-section-sub">
              Most outreach breaks between “found a company” and “followed up”. ApplyEmail keeps the
              whole loop in one calm workspace.
            </p>
          </div>

          <div className="lp-flow-rail" aria-hidden="true">
            <span className="lp-rail-track" />
            <span className="lp-rail-pulse" />
            {flowRail.map((label, index) => (
              <span key={label} className="lp-rail-node">
                <span className="lp-rail-dot">{index + 1}</span>
                <span className="lp-rail-label">{label}</span>
              </span>
            ))}
          </div>

          <ol className="lp-loop-grid">
            {loopSteps.map((step, index) => (
              <li
                key={step.number}
                data-reveal
                style={
                  {
                    "--reveal-delay": `${index * 80}ms`,
                    "--icon-bg": step.iconBg,
                    "--icon-fg": step.iconFg
                  } as CSSProperties
                }
                className="lp-card lp-loop-card"
              >
                <span className="lp-loop-ghost" aria-hidden="true">{step.number}</span>
                <div className="lp-loop-top">
                  <span className="lp-loop-step">Step {step.number}</span>
                  <span className="lp-loop-icon">
                    <Glyph icon={step.icon} size={18} />
                  </span>
                </div>
                <h3 className="lp-card-title">{step.title}</h3>
                <p className="lp-card-copy">{step.copy}</p>
                <div className="lp-loop-foot">
                  <p className="lp-loop-detail">{step.detail}</p>
                  <ArrowRight size={13} className="lp-loop-arrow" aria-hidden="true" />
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ----------------------------------------------------------------- Why */}
      <section id="why" data-reveal className="lp-section lp-why">
        <div className="lp-shell">
          <div className="lp-section-head">
            <p className="lp-eyebrow">Why ApplyEmail</p>
            <h2 className="lp-display lp-section-title">
              Built to be trusted, <em>not blasted.</em>
            </h2>
            <p className="lp-section-sub">
              The difference isn't a better subject line. It's knowing who to write to, why they fit, and
              what happens after you hit send.
            </p>
          </div>

          <div className="lp-compare">
            <div className="lp-card lp-compare-card lp-compare-muted">
              <p className="lp-compare-label">The spray-and-pray loop</p>
              <ul className="lp-compare-list">
                {[
                  "The same email to everyone",
                  "Guessed or scraped addresses",
                  "No idea who actually decides",
                  "Templates that ignore the person's role",
                  "A follow-up only if you remember",
                  "Replies and records scattered everywhere"
                ].map((item) => (
                  <li key={item}>
                    <span className="lp-compare-mark lp-compare-mark-x">
                      <X size={11} strokeWidth={3} />
                    </span>
                    {item}
                  </li>
                ))}
              </ul>
              <p className="lp-compare-foot">Volume, not relevance.</p>
            </div>

            <div className="lp-card lp-card-dark lp-compare-card">
              <p className="lp-compare-label lp-compare-label-light">The ApplyEmail loop</p>
              <ul className="lp-compare-list lp-compare-list-light">
                {[
                  "A shared public Company Feed — stored and refreshed when you ask",
                  "Companies matched to your resume, with sources",
                  "Verified work emails for decision-makers",
                  "Persona-aware drafts grounded in your work",
                  "Quick Send, campaigns and confirm-before-send Gmail",
                  "Follow-up scheduled — cancelled on reply"
                ].map((item) => (
                  <li key={item}>
                    <span className="lp-compare-mark lp-compare-mark-check">
                      <Check size={11} strokeWidth={3} />
                    </span>
                    {item}
                  </li>
                ))}
              </ul>
              <p className="lp-compare-foot lp-compare-foot-light">Relevance, with receipts.</p>
            </div>
          </div>

          <div className="lp-values">
            {[
              {
                icon: Globe,
                title: "Grounded in evidence",
                copy: "Every feed entry and research match carries its public source. Companies come with fit reasoning and hiring signals — and when evidence is thin, you get fewer matches, never invented ones."
              },
              {
                icon: ShieldCheck,
                title: "Human in the loop",
                copy: "You check the recipient, subject, body and resume before anything sends — from a single draft, Quick Send or a campaign. Feed verification is anonymous and rounded, with privacy controls in Settings."
              },
              {
                icon: Reply,
                title: "Follow-through built in",
                copy: "Follow-ups are scheduled automatically and cancelled the moment someone replies. Replies, AI reply drafts and every sent record live in one calm workspace."
              }
            ].map((value, index) => (
              <article
                key={value.title}
                data-reveal
                style={{ "--reveal-delay": `${index * 80}ms` } as CSSProperties}
                className="lp-value"
              >
                <span className="lp-value-icon">
                  <Glyph icon={value.icon} size={17} />
                </span>
                <h3 className="lp-value-title">{value.title}</h3>
                <p className="lp-value-copy">{value.copy}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* ------------------------------------------------------------- Pricing */}
      <section id="pricing" data-reveal className="lp-section lp-pricing">
        <div className="lp-pricing-glow" aria-hidden="true" />
        <div className="lp-shell">
          <div className="lp-section-head lp-section-head-center">
            <p className="lp-eyebrow">Pricing</p>
            <h2 className="lp-display lp-section-title">
              Start free. <em>Upgrade when you're ready to reach out.</em>
            </h2>
            <p className="lp-section-sub">
              Every plan keeps the same human-approval flow. Paid plans add verified contact details,
              sending and follow-ups.
            </p>
          </div>

          <div className="lp-plans">
            {plans.map((plan, index) => (
              <article
                key={plan.name}
                data-reveal
                style={{ "--reveal-delay": `${index * 80}ms` } as CSSProperties}
                className={`lp-card lp-plan ${plan.featured ? "lp-plan-featured" : ""}`}
              >
                {plan.featured && <span className="lp-plan-badge">Most popular</span>}
                <p className="lp-plan-name">{plan.name}</p>
                <p className="lp-plan-price">
                  {plan.price}
                  <span>{plan.cadence}</span>
                </p>
                <p className="lp-plan-summary">{plan.summary}</p>
                <ul className="lp-plan-features">
                  {plan.features.map((feature) => (
                    <li key={feature}>
                      <Check size={12} strokeWidth={3} /> {feature}
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={() => navigate("/signup")}
                  className={`lp-btn lp-plan-cta ${plan.featured ? "lp-btn-primary" : "lp-btn-ghost"}`}
                >
                  {plan.cta}
                  <ArrowRight size={15} />
                </button>
              </article>
            ))}
          </div>
          <p className="lp-pricing-note">
            Prices in INR. Search allowances reset monthly. Cancel anytime from Billing.
          </p>
        </div>
      </section>

      {/* ----------------------------------------------------------------- FAQ */}
      <section id="faq" data-reveal className="lp-section lp-faq-section" aria-label="Frequently asked questions">
        <div className="lp-shell lp-faq-shell">
          <div className="lp-faq-intro">
            <p className="lp-eyebrow">Questions</p>
            <h2 className="lp-display lp-section-title">
              The things people <em>ask first.</em>
            </h2>
            <p className="lp-section-sub">
              Still unsure? The 2-minute tour shows the whole loop, including the review step before
              anything sends.
            </p>
            <button type="button" onClick={watchTour} className="lp-btn lp-btn-ghost mt-6">
              <span className="lp-play-dot">
                <Play size={10} fill="currentColor" strokeWidth={0} />
              </span>
              Watch the tour
            </button>
          </div>

          <div className="lp-faq">
            {faqs.map((faq) => (
              <details key={faq.q}>
                <summary>
                  {faq.q}
                  <span className="lp-faq-mark" aria-hidden="true" />
                </summary>
                <p>{faq.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* ------------------------------------------------------------ Final CTA */}
      <section className="lp-section lp-cta-section">
        <div className="lp-shell">
          <div data-reveal className="lp-final-cta">
            <div className="lp-final-glow" aria-hidden="true" />
            <div className="lp-final-rings" aria-hidden="true">
              <span />
              <span />
            </div>
            <div className="lp-final-orbs" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
            <div className="lp-final-copy">
              <p className="lp-eyebrow lp-eyebrow-light">Ready when you are</p>
              <h2 className="lp-display lp-final-title">
                Find companies worth a <em>closer look.</em>
              </h2>
              <p className="lp-final-sub">
                Start with your resume. Leave with a sourced shortlist, the right people, and a
                follow-up that actually happens.
              </p>
            </div>
            <div className="lp-final-actions">
              <button
                type="button"
                onClick={() => navigate("/signup")}
                className="lp-btn lp-btn-butter group"
              >
                Create your account
                <ArrowRight size={16} className="transition-transform duration-200 group-hover:translate-x-1" />
              </button>
              <button type="button" onClick={watchTour} className="lp-btn lp-btn-dark-ghost">
                <Play size={11} fill="currentColor" strokeWidth={0} />
                Watch the tour
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* -------------------------------------------------------------- Footer */}
      <footer className="lp-footer">
        <div className="lp-shell">
          <div className="lp-footer-grid">
            <div className="lp-footer-brand">
              <a className="inline-flex min-h-11 items-center gap-2.5" href="/" aria-label="ApplyEmail home">
                <LogoMark size={30} />
                <Wordmark className="text-[18px]" />
              </a>
              <p className="lp-footer-tagline">
                Research-first outreach for people who would rather be relevant than loud.
              </p>
            </div>

            <nav className="lp-footer-col" aria-label="Product">
              <p className="lp-footer-heading">Product</p>
              <a href="#features">All features</a>
              <a href="#how-it-works">How it works</a>
              <a href="#for-you">Who it's for</a>
              <a href="#pricing">Pricing</a>
              <a href="#faq">FAQ</a>
              <button type="button" onClick={watchTour}>Product tour</button>
            </nav>

            <nav className="lp-footer-col" aria-label="Account">
              <p className="lp-footer-heading">Account</p>
              <button type="button" onClick={() => navigate("/signup")}>Create an account</button>
              <button type="button" onClick={() => navigate("/login")}>Sign in</button>
              <a href="mailto:hello@applyemail.app">Contact</a>
            </nav>

            <div className="lp-footer-col">
              <p className="lp-footer-heading">A note</p>
              <p className="lp-footer-note">
                Every email is reviewed by you and sent from your own Gmail. Nothing goes out
                automatically.
              </p>
            </div>
          </div>

          <div className="lp-footer-bottom">
            <span>© 2026 ApplyEmail</span>
            <span className="lp-footer-made">
              Built for thoughtful outreach
            </span>
          </div>
        </div>
      </footer>
    </main>
  );
}
