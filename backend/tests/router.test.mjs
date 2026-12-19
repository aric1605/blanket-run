import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { AWS_REGION, TABLES, docClient } from "../db.mjs";
import { handler } from "../index.mjs";
import {
  badRequest,
  conflict,
  created,
  errorResponse,
  internalError,
  notFound,
  ok,
} from "../utils/response.mjs";
import {
  ALLOWED_ITEMS,
  ALLOWED_URGENCY,
  CLAIM_STATUSES,
  MAX_QUANTITY,
  parseJsonBody,
  validateId,
  validateItem,
  validateNonEmptyString,
  validateQuantity,
  validateUrgency,
} from "../utils/validation.mjs";

function makeEvent(method, rawPath, extra = {}) {
  return {
    version: "2.0",
    rawPath,
    requestContext: {
      http: { method, path: rawPath },
    },
    ...extra,
  };
}

function assertNoCorsHeaders(headers) {
  for (const key of Object.keys(headers || {})) {
    assert.equal(
      key.toLowerCase().startsWith("access-control-"),
      false,
      `Unexpected CORS header: ${key}`
    );
  }
}

afterEach(() => {
  mock.restoreAll();
});

describe("db and utils foundation", () => {
  it("exports ap-south-1 region, frozen table names, and DocumentClient", () => {
    assert.equal(AWS_REGION, "ap-south-1");
    assert.deepEqual(TABLES, {
      NEEDS: "BlanketRun-Needs",
      STOCK: "BlanketRun-Stock",
      CLAIMS: "BlanketRun-Claims",
      ACTIVITY: "BlanketRun-Activity",
      NOTIFICATIONS: "BlanketRun-Notifications",
      NOTIFICATION_PREFERENCES: "BlanketRun-NotificationPreferences",
    });
    assert.ok(Object.isFrozen(TABLES));
    assert.throws(() => {
      TABLES.NEEDS = "OtherTable";
    }, TypeError);
    assert.equal(typeof docClient.send, "function");
  });

  it("formats JSON responses and errors without CORS headers", () => {
    const r200 = ok({ hello: "world" });
    assert.equal(r200.statusCode, 200);
    assertNoCorsHeaders(r200.headers);
    assert.deepEqual(r200.headers, { "Content-Type": "application/json" });
    assert.deepEqual(JSON.parse(r200.body), { hello: "world" });

    assert.equal(created({ id: "need-1" }).statusCode, 201);
    assert.equal(badRequest("BAD", "bad").statusCode, 400);
    assert.equal(notFound().statusCode, 404);
    assert.equal(conflict("CONFLICT", "conflict").statusCode, 409);
    assert.equal(internalError().statusCode, 500);

    const rErr = errorResponse(409, "INSUFFICIENT_STOCK", "Not enough stock.");
    assertNoCorsHeaders(rErr.headers);
    assert.deepEqual(JSON.parse(rErr.body), {
      error: { code: "INSUFFICIENT_STOCK", message: "Not enough stock." },
    });
  });

  it("validates constants, JSON bodies, strings, enums, quantities, and ids", () => {
    assert.deepEqual(ALLOWED_ITEMS, ["BLANKETS", "JACKETS", "FOOD", "MEDICINE"]);
    assert.deepEqual(ALLOWED_URGENCY, ["HIGH", "MEDIUM", "LOW"]);
    assert.deepEqual(CLAIM_STATUSES, ["CLAIMED", "PICKED_UP", "DELIVERED", "CANCELLED"]);
    assert.equal(MAX_QUANTITY, 10000);

    const b64 = Buffer.from('{"item":"BLANKETS"}', "utf8").toString("base64");
    assert.deepEqual(parseJsonBody({ body: b64, isBase64Encoded: true }), {
      ok: true,
      value: { item: "BLANKETS" },
    });
    assert.equal(parseJsonBody({ body: "" }).ok, false);
    assert.equal(parseJsonBody({ body: "{bad" }).ok, false);
    assert.equal(parseJsonBody({ body: "[]" }).ok, false);
    assert.equal(parseJsonBody({ body: "null" }).ok, false);

    assert.deepEqual(validateNonEmptyString("  Hope Shelter  ", "shelterName"), {
      ok: true,
      value: "Hope Shelter",
    });
    assert.equal(validateNonEmptyString("   ", "shelterName").ok, false);
    assert.equal(validateNonEmptyString(123, "shelterName").ok, false);

    assert.equal(validateItem("BLANKETS").ok, true);
    assert.equal(validateItem("blankets").ok, false);
    assert.equal(validateUrgency("HIGH").ok, true);
    assert.equal(validateUrgency("CRITICAL").ok, false);

    assert.equal(validateQuantity(40).ok, true);
    assert.equal(validateQuantity(0).ok, false);
    assert.equal(validateQuantity(-1).ok, false);
    assert.equal(validateQuantity(1.5).ok, false);
    assert.equal(validateQuantity("10").ok, false);
    assert.equal(validateQuantity(MAX_QUANTITY + 1).ok, false);

    assert.equal(validateId("need-9f3a1c").ok, true);
    assert.equal(validateId("need 123").ok, false);
    assert.equal(validateId("").ok, false);
  });
});

describe("Lambda HTTP API v2.0 router", () => {
  it("handles GET /health, trailing slash, and lowercase method", async () => {
    const res1 = await handler(makeEvent("GET", "/health"));
    assert.equal(res1.statusCode, 200);
    assertNoCorsHeaders(res1.headers);
    const body = JSON.parse(res1.body);
    assert.equal(body.status, "healthy");
    assert.equal(body.message, "Blanket Run backend is running!");
    assert.ok(!Number.isNaN(Date.parse(body.timestamp)));

    const res2 = await handler(makeEvent("get", "/health/"));
    assert.equal(res2.statusCode, 200);
  });

  it("matches parameterized routes and URL-decodes path params", async () => {
    const seenIds = [];
    mock.method(docClient, "send", async (command) => {
      if (command.input?.Key?.id) {
        seenIds.push(command.input.Key.id);
        return {
          Item: {
            id: command.input.Key.id,
            shelterName: "Hope Shelter",
            item: "BLANKETS",
            quantity: 40,
            allocatedQuantity: 0,
            remainingQuantity: 40,
            deliveredQuantity: 0,
            urgency: "LOW",
            createdAt: "2026-12-19T10:00:00.000Z",
            updatedAt: "2026-12-19T10:05:00.000Z",
          },
        };
      }
      return {};
    });

    const res = await handler(
      makeEvent("PATCH", "/needs/need%2Dabc123", {
        body: JSON.stringify({ urgency: "LOW" }),
      })
    );
    assert.equal(res.statusCode, 200);
    assertNoCorsHeaders(res.headers);
    assert.deepEqual(seenIds, ["need-abc123"]);
    assert.equal(JSON.parse(res.body).id, "need-abc123");
  });

  it("returns 400 INVALID_PATH_PARAM on malformed URL encoding", async () => {
    const res = await handler(
      makeEvent("PATCH", "/needs/%E0%A4%A", {
        body: JSON.stringify({ urgency: "LOW" }),
      })
    );
    assert.equal(res.statusCode, 400);
    assertNoCorsHeaders(res.headers);
    assert.equal(JSON.parse(res.body).error.code, "INVALID_PATH_PARAM");
  });

  it("returns 404 NOT_FOUND for unsupported methods, unknown paths, and unimplemented routes", async () => {
    const cases = [
      ["POST", "/health"],
      ["DELETE", "/needs"],
      ["PUT", "/needs"],
      ["GET", "/needs/need-123"],
      ["DELETE", "/stock"],
      ["PUT", "/stock"],
      ["GET", "/stock/stock-123"],
      ["DELETE", "/claims"],
      ["PUT", "/claims"],
      ["GET", "/claims/claim-123"],
      ["GET", "/unknown"],
      ["GET", "/"],
    ];

    for (const [method, path] of cases) {
      const res = await handler(makeEvent(method, path));
      assert.equal(res.statusCode, 404, `${method} ${path} should return 404`);
      assertNoCorsHeaders(res.headers);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, "NOT_FOUND");
      assert.ok(body.error.message.includes(path));
    }
  });

  it("returns 400 INVALID_REQUEST when HTTP method is missing", async () => {
    const res = await handler({});
    assert.equal(res.statusCode, 400);
    assertNoCorsHeaders(res.headers);
    assert.equal(JSON.parse(res.body).error.code, "INVALID_REQUEST");
  });

  it("returns 500 INTERNAL_ERROR without leaking internal details on unexpected exceptions", async () => {
    const consoleSpy = mock.method(console, "error", () => {});
    mock.method(docClient, "send", async () => {
      throw new Error("Sensitive DynamoDB failure detail");
    });

    const res = await handler(makeEvent("GET", "/needs"));
    assert.equal(res.statusCode, 500);
    assertNoCorsHeaders(res.headers);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, "INTERNAL_ERROR");
    assert.equal(body.error.message.includes("Sensitive"), false);
    assert.equal(consoleSpy.mock.callCount(), 1);
  });
});
