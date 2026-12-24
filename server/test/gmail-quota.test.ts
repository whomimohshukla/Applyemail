import assert from "node:assert/strict";
import test, { before } from "node:test";

type GmailModule = typeof import("../src/services/gmail.service.js");
type MockGmail = NonNullable<Parameters<GmailModule["findInboxRepliesBySender"]>[2]>["gmailClient"];

let gmail: GmailModule;

before(async () => {
  process.env.DATABASE_URL ||= "postgresql://postgres:postgres@localhost:5432/applyemail?schema=public";
  process.env.SESSION_SECRET ||= "test-session-secret-at-least-32-chars-long";
  gmail = await import("../src/services/gmail.service.js");
});

function quotaExceededError() {
  const message = "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user' of service 'gmail.googleapis.com' for consumer 'project_number:725080941350'.";
  return {
    code: 403,
    status: 403,
    message,
    response: {
      status: 403,
      headers: {},
      data: {
        error: {
          code: 403,
          message,
          errors: [{ domain: "usageLimits", reason: "rateLimitExceeded", message }]
        }
      }
    }
  };
}

function credentials(tag: string): GmailModule["GmailCredentials"] {
  return {
    accessToken: `access-${tag}`,
    refreshToken: `refresh-${tag}`,
    expiryDate: Date.now() + 3_600_000
  };
}

test("isGmailQuotaError classifies Gmail 403 quota rejections without mislabelling permissions", () => {
  assert.equal(gmail.isGmailQuotaError(quotaExceededError()), true);
  assert.equal(gmail.isGmailQuotaError({ code: 429, message: "Too Many Requests" }), true);
  assert.equal(gmail.isGmailQuotaError({
    code: 403,
    message: "Request had insufficient authentication scopes",
    response: { status: 403, data: { error: { message: "insufficient scopes" } } }
  }), false);
});

test("quota messages are actionable and never show raw Google project errors", () => {
  const send = gmail.gmailQuotaMessage("send");
  assert.match(send, /rate-limiting/i);
  assert.match(send, /was not sent/i);
  assert.doesNotMatch(send, /project_number|Total Query Cost|725080941350/);
  assert.match(gmail.gmailQuotaMessage("read"), /wait about a minute/i);
});

test("buildInboxReplySearchQuery ORs candidate senders into one search", () => {
  assert.equal(
    gmail.buildInboxReplySearchQuery(["a@example.com", "b@example.com"], 1798035342),
    "after:1798035342 {from:a@example.com from:b@example.com}"
  );
});

test("findInboxRepliesBySender batches sender searches and ignores automated mail", async () => {
  const since = new Date("2026-12-20T00:00:00Z");
  const afterEpoch = Math.floor((since.getTime() - 60_000) / 1000);
  const senders = Array.from({ length: 50 }, (_, index) => ({
    email: `person${index}@example.com`,
    since
  }));
  const queries: string[] = [];
  const detailCalls: string[] = [];

  const client = {
    users: {
      messages: {
        list: async (params: { q: string }) => {
          queries.push(params.q);
          if (params.q.includes("from:person10@example.com")) {
            return {
              data: {
                messages: [
                  { id: "reply-real", threadId: "thread-10" },
                  { id: "reply-away", threadId: "thread-10" }
                ]
              }
            };
          }
          return { data: { messages: [] } };
        },
        get: async (params: { id: string }) => {
          detailCalls.push(params.id);
          if (params.id === "reply-away") {
            return {
              data: {
                id: params.id,
                labelIds: ["INBOX"],
                internalDate: String(since.getTime() + 120_000),
                payload: {
                  headers: [
                    { name: "From", value: "person10@example.com" },
                    { name: "Auto-Submitted", value: "auto-replied" }
                  ]
                }
              }
            };
          }
          return {
            data: {
              id: params.id,
              threadId: "thread-10",
              labelIds: ["INBOX"],
              internalDate: String(since.getTime() + 60_000),
              payload: {
                headers: [{ name: "From", value: "person10@example.com" }]
              }
            }
          };
        }
      }
    }
  } as unknown as MockGmail;

  const matches = await gmail.findInboxRepliesBySender(credentials("batch"), senders, {
    concurrency: 2,
    gmailClient: client
  });

  assert.ok(queries.length <= Math.ceil(50 / 12), `expected batched searches, got ${queries.length}`);
  assert.equal(queries.length, 5);
  assert.match(queries[0]!, /^after:\d+ \{from:.* from:.*\}$/);
  assert.ok(queries.some((query) => query.includes("from:person10@example.com")));
  assert.ok(queries.every((query) => query.startsWith(`after:${afterEpoch} `)));
  assert.deepEqual(detailCalls, ["reply-real", "reply-away"]);
  assert.equal(matches.length, 1);
  assert.equal(matches[0]!.senderEmail, "person10@example.com");
  assert.equal(matches[0]!.messageId, "reply-real");
});

test("findBounceMessages caps full reads and skips already-examined bounce stubs", async () => {
  const since = new Date("2026-12-01T00:00:00Z");
  const stubs = Array.from({ length: 60 }, (_, index) => ({ id: `bounce-${index}`, threadId: `thread-${index}` }));
  const read: string[] = [];
  const examined: string[] = [];
  const client = {
    users: {
      messages: {
        list: async () => ({ data: { messages: stubs } }),
        get: async (params: { id: string }) => {
          read.push(params.id);
          return {
            data: {
              id: params.id,
              labelIds: ["INBOX"],
              payload: { headers: [{ name: "From", value: "mailer-daemon@googlemail.com" }] }
            }
          };
        }
      }
    }
  } as unknown as MockGmail;

  const skipMessageIds = new Set(stubs.slice(0, 10).map((stub) => stub.id));
  const bounces = await gmail.findBounceMessages(credentials("bounces"), {
    since,
    maxResults: 100,
    maxReads: 10,
    skipMessageIds,
    onMessageExamined: (id) => examined.push(id),
    gmailClient: client
  });

  assert.deepEqual(bounces, []);
  assert.equal(read.length, 10);
  assert.equal(examined.length, 10);
  assert.equal(new Set(read).size, 10);
  assert.ok(read.every((id) => !skipMessageIds.has(id)));
});

test("a Gmail quota rejection sets a cooldown and stops further Gmail requests", async () => {
  let listCalls = 0;
  const client = {
    users: {
      messages: {
        list: async () => {
          listCalls += 1;
          throw quotaExceededError();
        }
      }
    }
  } as unknown as MockGmail;
  const creds = credentials("cooldown");
  const senders = [{ email: "someone@example.com", since: new Date("2026-12-20T00:00:00Z") }];

  await assert.rejects(
    () => gmail.findInboxRepliesBySender(creds, senders, { gmailClient: client }),
    (error: unknown) => {
      assert.ok(error instanceof gmail.GmailError);
      assert.equal(error.code, "QUOTA_EXCEEDED");
      assert.match(error.message, /rate-limiting/i);
      return true;
    }
  );
  assert.equal(listCalls, 1);

  await assert.rejects(
    () => gmail.findInboxRepliesBySender(creds, senders, { gmailClient: client }),
    (error: unknown) => {
      assert.ok(error instanceof gmail.GmailError);
      assert.equal(error.code, "QUOTA_EXCEEDED");
      return true;
    }
  );
  assert.equal(listCalls, 1, "cooldown must prevent additional Gmail requests");
});
