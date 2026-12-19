import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import {
  ListSubscriptionsByTopicCommand,
  SetSubscriptionAttributesCommand,
  SubscribeCommand,
  UnsubscribeCommand,
} from "@aws-sdk/client-sns";
import { docClient } from "../db.mjs";
import { handler } from "../index.mjs";
import {
  SNS_CATEGORIES,
  buildFilterPolicy,
  maskEmail,
  publishExternalNotificationForEvent,
  resetSnsStateForTesting,
  setSnsClientForTesting,
  validateEmail,
  validateSnsCategories,
} from "../utils/sns.mjs";

const ENV_KEYS = [
  "AUTH_MODE",
  "COGNITO_ISSUER",
  "COGNITO_APP_CLIENT_ID",
  "COGNITO_DOMAIN",
  "SNS_ENABLED",
  "SNS_ALERTS_TOPIC_ARN",
];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

function restoreEnv() {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
}

function enableRequiredAuth() {
  process.env.AUTH_MODE = "REQUIRED";
  process.env.COGNITO_ISSUER = "https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_POOL";
  process.env.COGNITO_APP_CLIENT_ID = "client-123";
  process.env.COGNITO_DOMAIN = "https://blanket-run.auth.ap-south-1.amazoncognito.com";
}

function makeEvent(method, rawPath, { claims, body, headers } = {}) {
  return {
    version: "2.0",
    rawPath,
    headers: headers || {},
    requestContext: {
      http: { method, path: rawPath },
      ...(claims ? { authorizer: { jwt: { claims } } } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
}

function makeClaims({
  sub = "user-1",
  email,
  emailVerified,
  groups = ["VOLUNTEER"],
} = {}) {
  return {
    sub,
    token_use: "access",
    iss: "https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_POOL",
    client_id: "client-123",
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...(email !== undefined ? { email } : {}),
    ...(emailVerified !== undefined ? { email_verified: emailVerified } : {}),
    "cognito:groups": groups,
  };
}

afterEach(() => {
  mock.restoreAll();
  resetSnsStateForTesting();
  restoreEnv();
});

describe("SNS utils (Phase 16 — R16.1–R16.3)", () => {
  it("supports only public broadcast categories and builds accurate FilterPolicy", () => {
    assert.deepEqual(SNS_CATEGORIES, ["URGENT_NEED", "STOCK_SHORTAGE"]);
    assert.equal(validateEmail("  Alex@Example.org ").value, "alex@example.org");
    assert.equal(validateSnsCategories(["URGENT_NEED", "URGENT_NEED"]).value.length, 1);
    assert.equal(validateSnsCategories(["CLAIM_CREATED"]).ok, false);
    assert.equal(validateSnsCategories(["SMS_ALERT"]).ok, false);
    assert.equal(maskEmail("alex.mercer@example.org"), "al****@example.org");

    assert.deepEqual(
      buildFilterPolicy({ emailEnabled: true, categories: ["URGENT_NEED"] }),
      { category: ["URGENT_NEED"] }
    );
    assert.deepEqual(
      buildFilterPolicy({ emailEnabled: false, categories: ["URGENT_NEED"] }),
      { category: ["__DISABLED__"] }
    );
    assert.deepEqual(
      buildFilterPolicy({ emailEnabled: true, categories: [] }),
      { category: ["__DISABLED__"] }
    );
  });

  it("no-ops when SNS_ENABLED is not true and blocks personal claim broadcasts", async () => {
    const sent = [];
    setSnsClientForTesting({ send: async (cmd) => sent.push(cmd) });

    delete process.env.SNS_ENABLED;
    const disabled = await publishExternalNotificationForEvent({
      category: "URGENT_NEED",
      eventId: "act-1",
      event: { metadata: { item: "BLANKETS", quantity: 20 } },
    });
    assert.equal(disabled.reason, "SNS_DISABLED");
    assert.equal(sent.length, 0);

    process.env.SNS_ENABLED = "true";
    process.env.SNS_ALERTS_TOPIC_ARN = "arn:aws:sns:ap-south-1:123456789012:BlanketRun-Alerts";

    for (const privateCat of ["CLAIM_CREATED", "CLAIM_CANCELLED", "CLAIM_PICKED_UP", "CLAIM_DELIVERED"]) {
      const blocked = await publishExternalNotificationForEvent({
        category: privateCat,
        eventId: `act-${privateCat}`,
        event: { metadata: { item: "BLANKETS", quantity: 5, reportedActorName: "Private" } },
      });
      assert.equal(blocked.published, false);
      assert.equal(blocked.reason, "UNSUPPORTED_OR_PERSONAL_CATEGORY");
    }
    assert.equal(sent.length, 0);
  });

  it("publishes sanitized broadcast alerts with category attribute, deduplicates, and isolates failures", async () => {
    process.env.SNS_ENABLED = "true";
    process.env.SNS_ALERTS_TOPIC_ARN = "arn:aws:sns:ap-south-1:123456789012:BlanketRun-Alerts";

    const sent = [];
    setSnsClientForTesting({ send: async (cmd) => sent.push(cmd) });

    const first = await publishExternalNotificationForEvent({
      category: "URGENT_NEED",
      eventId: "act-dup-1",
      event: { metadata: { item: "BLANKETS", quantity: 40, shelterName: "Hope", address: "Secret" } },
    });
    assert.equal(first.published, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].input.Message.includes("Secret"), false);
    assert.equal(sent[0].input.Message.includes("Hope"), false);
    assert.equal(sent[0].input.MessageAttributes.category.StringValue, "URGENT_NEED");

    const dup = await publishExternalNotificationForEvent({
      category: "URGENT_NEED",
      eventId: "act-dup-1",
      event: { metadata: { item: "BLANKETS", quantity: 40 } },
    });
    assert.equal(dup.reason, "DUPLICATE_EVENT");
    assert.equal(sent.length, 1);

    const warnSpy = mock.method(console, "warn", () => {});
    setSnsClientForTesting({
      send: async () => {
        throw new Error("SNS unavailable");
      },
    });
    const failed = await publishExternalNotificationForEvent({
      category: "STOCK_SHORTAGE",
      eventId: "act-fail-1",
      event: { metadata: { item: "FOOD", availableQuantity: 2, status: "LOW_STOCK" } },
    });
    assert.equal(failed.published, false);
    assert.equal(failed.reason, "PUBLISH_FAILED");
    assert.equal(warnSpy.mock.callCount(), 1);
  });
});

describe("SNS preferences and subscriptions routes (Phase 16 — R16.1–R16.3)", () => {
  it("rejects unverified/arbitrary client emails and verifies via Cognito UserInfo", async () => {
    enableRequiredAuth();
    process.env.SNS_ENABLED = "true";
    process.env.SNS_ALERTS_TOPIC_ARN = "arn:aws:sns:ap-south-1:123456789012:BlanketRun-Alerts";

    mock.method(docClient, "send", async () => ({}));
    setSnsClientForTesting(
      {
        send: async (cmd) => {
          if (cmd instanceof SubscribeCommand) {
            return { SubscriptionArn: "pending confirmation" };
          }
          return {};
        },
      },
      async () => ({
        ok: true,
        json: async () => ({
          sub: "user-1",
          email: "verified@example.org",
          email_verified: true,
        }),
      })
    );

    // Missing both claim email and Bearer header for UserInfo -> rejected
    const noEmail = await handler(
      makeEvent("POST", "/notifications/subscriptions", {
        claims: makeClaims({ sub: "user-1" }),
        body: { email: "attacker@evil.example", consentGiven: true },
      })
    );
    assert.equal(noEmail.statusCode, 403);
    assert.equal(JSON.parse(noEmail.body).error.code, "VERIFIED_EMAIL_REQUIRED");

    // Client tries submitting a different email than Cognito UserInfo verified email -> 403
    const spoofed = await handler(
      makeEvent("POST", "/notifications/subscriptions", {
        claims: makeClaims({ sub: "user-1" }),
        headers: { Authorization: "Bearer fake-access-token" },
        body: { email: "other@evil.example", consentGiven: true },
      })
    );
    assert.equal(spoofed.statusCode, 403);
    assert.equal(JSON.parse(spoofed.body).error.code, "EMAIL_MISMATCH");

    // Valid verified UserInfo email succeeds
    const okSub = await handler(
      makeEvent("POST", "/notifications/subscriptions", {
        claims: makeClaims({ sub: "user-1" }),
        headers: { Authorization: "Bearer fake-access-token" },
        body: { consentGiven: true, categories: ["URGENT_NEED"] },
      })
    );
    assert.equal(okSub.statusCode, 200);
    assert.equal(JSON.parse(okSub.body).subscriptionStatus, "PENDING_CONFIRMATION");
    assert.equal(JSON.parse(okSub.body).maskedEmail, "ve****@example.org");
  });

  it("reconciles pending ARN via ListSubscriptionsByTopic, updates FilterPolicy on disable, resubscribes idempotently, and unsubscribes", async () => {
    enableRequiredAuth();
    process.env.SNS_ENABLED = "true";
    process.env.SNS_ALERTS_TOPIC_ARN = "arn:aws:sns:ap-south-1:123456789012:BlanketRun-Alerts";

    let storedRecord = null;
    mock.method(docClient, "send", async (cmd) => {
      if (cmd.constructor.name === "GetCommand") {
        return { Item: storedRecord ? { ...storedRecord } : undefined };
      }
      if (cmd.constructor.name === "PutCommand") {
        storedRecord = { ...cmd.input.Item };
        return {};
      }
      return {};
    });

    const recordedCommands = [];
    const confirmedArn = "arn:aws:sns:ap-south-1:123456789012:BlanketRun-Alerts:sub-confirmed-1";
    setSnsClientForTesting({
      send: async (cmd) => {
        recordedCommands.push(cmd);
        if (cmd instanceof SubscribeCommand) {
          return { SubscriptionArn: "pending confirmation" };
        }
        if (cmd instanceof ListSubscriptionsByTopicCommand) {
          return {
            Subscriptions: [
              { Protocol: "email", Endpoint: "real@example.org", SubscriptionArn: confirmedArn },
            ],
          };
        }
        return {};
      },
    });

    const claims = makeClaims({ email: "real@example.org", emailVerified: true });
    const sub = await handler(
      makeEvent("POST", "/notifications/subscriptions", {
        claims,
        body: { email: "real@example.org", consentGiven: true, categories: ["URGENT_NEED"] },
      })
    );
    assert.equal(sub.statusCode, 200);
    assert.equal(JSON.parse(sub.body).subscriptionStatus, "PENDING_CONFIRMATION");
    assert.equal(JSON.parse(sub.body).subscriptionArn, undefined);

    // Reconcile pending subscription -> discovers confirmed ARN via ListSubscriptionsByTopic and pushes FilterPolicy
    const reconciled = await handler(makeEvent("GET", "/notifications/preferences", { claims }));
    assert.equal(JSON.parse(reconciled.body).subscriptionStatus, "CONFIRMED");
    assert.equal(JSON.parse(reconciled.body).subscriptionArn, undefined);
    assert.ok(recordedCommands.some((c) => c instanceof ListSubscriptionsByTopicCommand));
    assert.ok(recordedCommands.some((c) => c instanceof SetSubscriptionAttributesCommand));

    // Disable email notifications -> updates FilterPolicy to __DISABLED__
    const disabled = await handler(
      makeEvent("PATCH", "/notifications/preferences", {
        claims,
        body: { emailEnabled: false, categories: ["URGENT_NEED"], consentGiven: false },
      })
    );
    assert.equal(disabled.statusCode, 200);
    const lastFilterCmd = recordedCommands
      .filter((c) => c instanceof SetSubscriptionAttributesCommand)
      .at(-1);
    assert.deepEqual(JSON.parse(lastFilterCmd.input.AttributeValue), {
      category: ["__DISABLED__"],
    });

    // Idempotent resubscribe on same confirmed email does NOT send a second SubscribeCommand
    const subCountBefore = recordedCommands.filter((c) => c instanceof SubscribeCommand).length;
    const resub = await handler(
      makeEvent("POST", "/notifications/subscriptions", {
        claims,
        body: { consentGiven: true, categories: ["STOCK_SHORTAGE"] },
      })
    );
    assert.equal(resub.statusCode, 200);
    assert.equal(
      recordedCommands.filter((c) => c instanceof SubscribeCommand).length,
      subCountBefore
    );

    // Unsubscribe cleans up ARN cleanly
    const unsub = await handler(makeEvent("DELETE", "/notifications/subscriptions", { claims }));
    assert.equal(unsub.statusCode, 200);
    assert.equal(JSON.parse(unsub.body).subscriptionStatus, "UNSUBSCRIBED");
    assert.ok(recordedCommands.some((c) => c instanceof UnsubscribeCommand));
  });

  it("matches PATCH /notifications/preferences ahead of PATCH /notifications/:id and blocks CLAIM_* categories", async () => {
    enableRequiredAuth();
    process.env.SNS_ENABLED = "true";
    mock.method(docClient, "send", async () => ({}));

    const claimCat = await handler(
      makeEvent("PATCH", "/notifications/preferences", {
        claims: makeClaims(),
        body: { emailEnabled: true, categories: ["CLAIM_CREATED"], consentGiven: true },
      })
    );
    assert.equal(claimCat.statusCode, 400);
    assert.equal(JSON.parse(claimCat.body).error.code, "INVALID_CATEGORIES");
  });
});
