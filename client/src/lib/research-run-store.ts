import { request } from "./api.js";
import { RUNS_CHANGED_EVENT, toast } from "./feedback.js";
import type { ResearchFilters, ResearchRun } from "../types/research.js";

export type ResearchRunRequest = {
  prompt: string;
  modelId: string;
  filters: ResearchFilters;
};

export type ResearchRunResponse = {
  run: ResearchRun;
  providersUsed?: string[];
};

type ActiveResearchRun = {
  userId: string;
  startedAt: number;
  promise: Promise<ResearchRunResponse>;
};

type FinishedResearchRun = {
  userId: string;
  result: ResearchRunResponse;
  finishedAt: number;
};

type FailedResearchRun = {
  userId: string;
  message: string;
  code?: string;
  finishedAt: number;
};

// A search can take a minute or more. Keeping its promise outside React means
// switching workspace tabs (which unmounts the research page) no longer throws
// away the progress or the finished result.
let activeRun: ActiveResearchRun | null = null;
let finishedRun: FinishedResearchRun | null = null;
let failedRun: FailedResearchRun | null = null;

export function getResearchRunState(userId: string) {
  return {
    active: activeRun?.userId === userId ? activeRun : null,
    finished: finishedRun?.userId === userId ? finishedRun : null,
    failed: failedRun?.userId === userId ? failedRun : null
  };
}

export function hasResearchRunState(userId: string) {
  const state = getResearchRunState(userId);
  return Boolean(state.active || state.finished || state.failed);
}

/** Drop a remembered result once the user opens another run or starts fresh. */
export function clearFinishedResearchRun(userId: string) {
  if (finishedRun?.userId === userId) finishedRun = null;
  if (failedRun?.userId === userId) failedRun = null;
}

function announceResult(result: ResearchRunResponse) {
  const foundCount = result.run.companies.length;
  if (result.run.status === "COMPLETED" && foundCount > 0) {
    toast.success(`Found ${foundCount} ${foundCount === 1 ? "company" : "companies"} for your brief`, {
      description: "Ranked by fit with sources cited — review each match below."
    });
  } else if (result.run.status === "COMPLETED") {
    toast.info("Search finished with no matches", {
      description: "Try widening your filters or rewording the brief, then run it again."
    });
  } else {
    toast.warning("Search finished without matches", {
      description: result.run.error || "Review the brief and filters, then try again."
    });
  }
}

function announceError(message: string, code?: string) {
  const limitHit = code === "RESEARCH_LIMIT";
  toast.error(message, {
    description: limitHit
      ? "Open Plans to keep searching now, or wait for your allowance to reset."
      : "Your brief and filters are saved — adjust them and try again."
  });
}

export function startResearchRun(userId: string, body: ResearchRunRequest) {
  // The form disables its submit button while a run is active, but returning
  // the same promise is a safe fallback if a double click slips through.
  if (activeRun?.userId === userId) return activeRun.promise;

  finishedRun = null;
  failedRun = null;

  let promise!: Promise<ResearchRunResponse>;
  promise = request<ResearchRunResponse>("/research/run", {
    method: "POST",
    body: JSON.stringify(body)
  })
    .then((result) => {
      finishedRun = { userId, result, finishedAt: Date.now() };
      announceResult(result);
      // Let the sidebar refresh its Recent searches list even if the research
      // page is unmounted when the run lands.
      window.dispatchEvent(new Event(RUNS_CHANGED_EVENT));
      return result;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "Company research could not be completed.";
      const code = (error as Error & { code?: string }).code;
      failedRun = { userId, message, code, finishedAt: Date.now() };
      announceError(message, code);
      throw error;
    })
    .finally(() => {
      if (activeRun?.promise === promise) activeRun = null;
    });

  activeRun = { userId, startedAt: Date.now(), promise };
  return promise;
}
