import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { docClient } from "../db.mjs";
import { handler } from "../index.mjs";
import {
  ALL_VOLUNTEERS_RECIPIENT,
  buildNotificationsFromActivityEvent,
  deriveNotificationId,
  emitNotificationsForActivityEvent,
  validateRecipientKey,
} from "../utils/notifications.mjs";

function makeEvent(method, rawPath, extra = {}) {
  return {
    version: "2.0",
    rawPath,
    requestContext: { http: { method, path: rawPath } },
    ...extra,
  };
}

const originalNotifEnabled = process.env.NOTIFICATIONS_ENABLED;

afterEach(() => {
  mock.restoreAll();
  if (originalNotifEnabled === undefined) {
    delete process.env.NOTIFICATIONS_ENABLED;
  } else {
    process.env.NOTIFICATIONS_ENABLED = originalNotifEnabled;
  }
});

describe("notifications utils (Phase 12)", () => {
  it("validates recipient keys and generates deterministic notification IDs", () => {
    assert.equal(validateRecipientKey(ALL_VOLUNTEERS_RECIPIENT).ok, true);
    assert.equal(validateRecipientKey("ROLE:SHELTER:hope-shelter").ok, true);
    assert.equal(validateRecipientKey("USER:sub_123.abc").ok, true);
    assert.equal(validateRecipientKey("invalid").ok, false);
    assert.equal(validateRecipientKey("ROLE:SHELTER:Has Spaces").ok, false);
    assert.equal(validateRecipientKey("").ok, false);

    const id1 = deriveNotificationId("act-123", "ROLE:SHELTER:hope-shelter");
    const id2 = deriveNotificationId("act-123", "ROLE:SHELTER:hope-shelter");
    const id3 = deriveNotificationId("act-123", "ROLE:COLLECTION:central-hub");
    assert.equal(id1, id2);
    assert.notEqual(id1, id3);
    assert.match(id1, /^notif-[a-f0-9]{24}$/);
  });

  it("maps all 6 supported activity event types to recipient notifications", () => {
    const base = {
      id: "act-uuid-1",
      entityType: "CLAIM",
      entityId: "claim-1",
      createdAt: "2026-12-19T12:00:00.000Z",
      metadata: {
        shelterName: "Hope Shelter",
        collectionPoint: "Central Hub",
        reportedActorName: "Alex",
        item: "BLANKETS",
        quantity: 10,
        urgency: "HIGH",
      },
    };

    const cases = [
      ["NEED_CREATED", [ALL_VOLUNTEERS_RECIPIENT]],
      ["NEED_CLOSED", ["ROLE:SHELTER:hope-shelter"]],
      ["CLAIM_CREATED", ["ROLE:SHELTER:hope-shelter", "ROLE:COLLECTION:central-hub"]],
      ["CLAIM_CANCELLED", ["ROLE:SHELTER:hope-shelter", "ROLE:COLLECTION:central-hub"]],
      ["CLAIM_PICKED_UP", ["ROLE:SHELTER:hope-shelter", "ROLE:COLLECTION:central-hub"]],
      ["CLAIM_DELIVERED", ["ROLE:SHELTER:hope-shelter", "ROLE:VOLUNTEER:alex"]],
    ];

    for (const [eventType, expectedRecipients] of cases) {
      const built = buildNotificationsFromActivityEvent({ ...base, eventType });
      assert.deepEqual(
        built.map((n) => n.recipientKey),
        expectedRecipients,
        `Mismatch for ${eventType}`
      );
      for (const n of built) {
        assert.equal(n.isRead, false);
        assert.equal(n.identityVerified, false);
      }
    }

    assert.deepEqual(
      buildNotificationsFromActivityEvent({ ...base, eventType: "STOCK_UPDATED" }),
      []
    );
  });

  it("skips writes when disabled, ignores duplicates, and never throws on DB errors", async () => {
    const sendSpy = mock.method(docClient, "send", async () => ({}));
    const event = {
      id: "act-1",
      eventType: "NEED_CREATED",
      entityType: "NEED",
      entityId: "need-1",
      createdAt: "2026-12-19T12:00:00.000Z",
      metadata: { shelterName: "Hope Shelter", item: "BLANKETS", quantity: 10, urgency: "HIGH" },
    };

    delete process.env.NOTIFICATIONS_ENABLED;
    const skipped = await emitNotificationsForActivityEvent(event);
    assert.deepEqual(skipped, { emitted: 0, skipped: true });
    assert.equal(sendSpy.mock.callCount(), 0);

    process.env.NOTIFICATIONS_ENABLED = "true";
    const okRes = await emitNotificationsForActivityEvent(event);
    assert.deepEqual(okRes, { emitted: 1, skipped: false });

    mock.restoreAll();
    mock.method(docClient, "send", async () => {
      const dupErr = new Error("Conditional check failed");
      dupErr.name = "ConditionalCheckFailedException";
      throw dupErr;
    });
    const dupRes = await emitNotificationsForActivityEvent(event);
    assert.deepEqual(dupRes, { emitted: 0, skipped: false });

    mock.restoreAll();
    const warnSpy = mock.method(console, "warn", () => {});
    mock.method(docClient, "send", async () => {
      throw new Error("DynamoDB unavailable");
    });
    const failRes = await emitNotificationsForActivityEvent(event);
    assert.deepEqual(failRes, { emitted: 0, skipped: false });
    assert.equal(warnSpy.mock.callCount(), 1);
  });
});

describe("notifications API routes (Phase 12)", () => {
  it("returns graceful disabled responses with zero DynamoDB calls when NOTIFICATIONS_ENABLED is unset or false", async () => {
    const sendSpy = mock.method(docClient, "send", async () => {
      throw new Error("Should not call DynamoDB when disabled");
    });

    delete process.env.NOTIFICATIONS_ENABLED;
    const getUnset = await handler(
      makeEvent("GET", "/notifications", {
        queryStringParameters: { recipientKey: ALL_VOLUNTEERS_RECIPIENT },
      })
    );
    assert.equal(getUnset.statusCode, 200);
    const unsetBody = JSON.parse(getUnset.body);
    assert.equal(unsetBody.notificationsEnabled, false);
    assert.deepEqual(unsetBody.notifications, []);
    assert.equal(unsetBody.unreadCount, 0);
    assert.equal(unsetBody.unreadCountIsExact, true);
    assert.equal(unsetBody.nextCursor, null);
    assert.ok(unsetBody.disabledReason);

    process.env.NOTIFICATIONS_ENABLED = "false";
    const patchDisabled = await handler(
      makeEvent("PATCH", "/notifications/notif-1", {
        body: JSON.stringify({
          recipientKey: ALL_VOLUNTEERS_RECIPIENT,
          createdAt: "2026-12-19T12:00:00.000Z",
          isRead: true,
        }),
      })
    );
    assert.equal(patchDisabled.statusCode, 503);
    assert.equal(JSON.parse(patchDisabled.body).error.code, "NOTIFICATIONS_DISABLED");
    assert.equal(sendSpy.mock.callCount(), 0);
  });

  it("GET /notifications paginates, computes unreadCount across pages, and pins cursor recipient", async () => {
    process.env.NOTIFICATIONS_ENABLED = "true";
    const seenStartKeys = [];
    let countCall = 0;

    mock.method(docClient, "send", async (cmd) => {
      if (cmd.input.Select === "COUNT") {
        countCall += 1;
        if (countCall === 1) {
          return { Count: 2, LastEvaluatedKey: { recipientKey: "ROLE:SHELTER:hope", sortKey: "k1" } };
        }
        return { Count: 3 };
      }

      if (cmd.input.ExclusiveStartKey) {
        seenStartKeys.push(cmd.input.ExclusiveStartKey);
      }

      return {
        Items: [
          {
            recipientKey: "ROLE:SHELTER:hope",
            sortKey: "2026-12-19T12:00:00.000Z#notif-abc",
            id: "notif-abc",
            eventId: "act-1",
            eventType: "CLAIM_CREATED",
            entityType: "CLAIM",
            entityId: "claim-1",
            title: "Supplies Claimed: BLANKETS",
            message: "Alex claimed 10 BLANKETS.",
            isRead: false,
            identityVerified: false,
            createdAt: "2026-12-19T12:00:00.000Z",
          },
        ],
        LastEvaluatedKey: {
          recipientKey: "ROLE:SHELTER:hope",
          sortKey: "2026-12-19T12:00:00.000Z#notif-abc",
        },
      };
    });

    const first = await handler(
      makeEvent("GET", "/notifications", {
        queryStringParameters: { recipientKey: "ROLE:SHELTER:hope", limit: "1", unreadOnly: "true" },
      })
    );
    assert.equal(first.statusCode, 200);
    const body = JSON.parse(first.body);
    assert.equal(body.notificationsEnabled, true);
    assert.equal(body.notifications.length, 1);
    assert.equal(body.unreadCount, 5);
    assert.equal(body.unreadCountIsExact, true);
    assert.ok(body.nextCursor);
    assert.equal(body.notifications[0].recipientKey, undefined);
    assert.equal(body.notifications[0].sortKey, undefined);

    const second = await handler(
      makeEvent("GET", "/notifications", {
        queryStringParameters: {
          recipientKey: "ROLE:SHELTER:other",
          cursor: body.nextCursor,
        },
      })
    );
    assert.equal(second.statusCode, 200);
    assert.deepEqual(seenStartKeys[0], {
      recipientKey: "ROLE:SHELTER:other",
      sortKey: "2026-12-19T12:00:00.000Z#notif-abc",
    });
  });

  it("caps unreadCount query pages at MAX_NOTIFICATION_QUERY_PAGES and reports unreadCountIsExact: false", async () => {
    process.env.NOTIFICATIONS_ENABLED = "true";
    let countCalls = 0;

    mock.method(docClient, "send", async (cmd) => {
      if (cmd.input.Select === "COUNT") {
        countCalls += 1;
        return {
          Count: 1,
          LastEvaluatedKey: { recipientKey: ALL_VOLUNTEERS_RECIPIENT, sortKey: `k-${countCalls}` },
        };
      }
      return { Items: [] };
    });

    const res = await handler(
      makeEvent("GET", "/notifications", {
        queryStringParameters: { recipientKey: ALL_VOLUNTEERS_RECIPIENT },
      })
    );
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(countCalls, 10);
    assert.equal(body.unreadCount, 10);
    assert.equal(body.unreadCountIsExact, false);
  });

  it("PATCH /notifications/{id} marks read, is idempotent preserving readAt, and returns 404 when missing", async () => {
    process.env.NOTIFICATIONS_ENABLED = "true";
    mock.method(docClient, "send", async () => ({
      Attributes: {
        id: "notif-1",
        eventId: "act-1",
        eventType: "CLAIM_CREATED",
        entityType: "CLAIM",
        entityId: "claim-1",
        title: "Supplies Claimed",
        message: "msg",
        isRead: true,
        readAt: "2026-12-19T12:05:00.000Z",
        identityVerified: false,
        createdAt: "2026-12-19T12:00:00.000Z",
      },
    }));

    const res = await handler(
      makeEvent("PATCH", "/notifications/notif-1", {
        body: JSON.stringify({
          recipientKey: "ROLE:SHELTER:hope",
          createdAt: "2026-12-19T12:00:00.000Z",
          isRead: true,
        }),
      })
    );
    assert.equal(res.statusCode, 200);
    assert.equal(JSON.parse(res.body).readAt, "2026-12-19T12:05:00.000Z");

    // Idempotent duplicate read preserves original readAt
    mock.restoreAll();
    mock.method(docClient, "send", async (cmd) => {
      if (cmd.constructor.name === "UpdateCommand") {
        const err = new Error("Already read");
        err.name = "ConditionalCheckFailedException";
        throw err;
      }
      return {
        Item: {
          id: "notif-1",
          eventId: "act-1",
          eventType: "CLAIM_CREATED",
          entityType: "CLAIM",
          entityId: "claim-1",
          title: "Supplies Claimed",
          message: "msg",
          isRead: true,
          readAt: "2026-12-19T12:05:00.000Z",
          identityVerified: false,
          createdAt: "2026-12-19T12:00:00.000Z",
        },
      };
    });

    const dup = await handler(
      makeEvent("PATCH", "/notifications/notif-1", {
        body: JSON.stringify({
          recipientKey: "ROLE:SHELTER:hope",
          createdAt: "2026-12-19T12:00:00.000Z",
          isRead: true,
        }),
      })
    );
    assert.equal(dup.statusCode, 200);
    assert.equal(JSON.parse(dup.body).readAt, "2026-12-19T12:05:00.000Z");

    // Missing notification -> 404
    mock.restoreAll();
    mock.method(docClient, "send", async (cmd) => {
      if (cmd.constructor.name === "UpdateCommand") {
        const err = new Error("Missing");
        err.name = "ConditionalCheckFailedException";
        throw err;
      }
      return {};
    });

    const missing = await handler(
      makeEvent("PATCH", "/notifications/notif-missing", {
        body: JSON.stringify({
          recipientKey: "ROLE:SHELTER:hope",
          createdAt: "2026-12-19T12:00:00.000Z",
          isRead: true,
        }),
      })
    );
    assert.equal(missing.statusCode, 404);
    assert.equal(JSON.parse(missing.body).error.code, "NOTIFICATION_NOT_FOUND");
  });

  it("rejects invalid query params on GET /notifications", async () => {
    process.env.NOTIFICATIONS_ENABLED = "true";
    const res1 = await handler(makeEvent("GET", "/notifications"));
    assert.equal(res1.statusCode, 400);
    assert.equal(JSON.parse(res1.body).error.code, "INVALID_RECIPIENT");

    const res2 = await handler(
      makeEvent("GET", "/notifications", {
        queryStringParameters: { recipientKey: ALL_VOLUNTEERS_RECIPIENT, limit: "999" },
      })
    );
    assert.equal(res2.statusCode, 400);
    assert.equal(JSON.parse(res2.body).error.code, "INVALID_LIMIT");

    const res3 = await handler(
      makeEvent("GET", "/notifications", {
        queryStringParameters: { recipientKey: ALL_VOLUNTEERS_RECIPIENT, cursor: "not-valid!!" },
      })
    );
    assert.equal(res3.statusCode, 400);
    assert.equal(JSON.parse(res3.body).error.code, "INVALID_CURSOR");
  });
});
