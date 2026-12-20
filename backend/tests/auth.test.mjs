import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { docClient, TABLES } from "../db.mjs";
import { handler } from "../index.mjs";
import { resolveAuthMode } from "../utils/auth.mjs";

const ENV_KEYS = [
  "AUTH_MODE",
  "COGNITO_ISSUER",
  "COGNITO_APP_CLIENT_ID",
  "NOTIFICATIONS_ENABLED",
];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

function restoreEnv() {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
}

function makeJwtClaims({
  sub,
  groups = [],
  tokenUse = "access",
  iss = "https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_TESTPOOL",
  clientId = "test-client-id",
  exp = Math.floor(Date.now() / 1000) + 3600,
  username = sub,
} = {}) {
  return {
    sub,
    token_use: tokenUse,
    iss,
    client_id: clientId,
    exp,
    username,
    "cognito:groups": groups,
  };
}

function makeAuthedEvent(method, rawPath, { claims, body, queryStringParameters } = {}) {
  return {
    version: "2.0",
    rawPath,
    requestContext: {
      http: { method, path: rawPath },
      ...(claims ? { authorizer: { jwt: { claims } } } : {}),
    },
    ...(queryStringParameters ? { queryStringParameters } : {}),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
}

function enableRequiredAuth() {
  process.env.AUTH_MODE = "REQUIRED";
  process.env.COGNITO_ISSUER =
    "https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_TESTPOOL";
  process.env.COGNITO_APP_CLIENT_ID = "test-client-id";
}

afterEach(() => {
  mock.restoreAll();
  restoreEnv();
});

describe("Phase 15 — AUTH_MODE, CORS, and JWT validation", () => {
  it("fails closed when AUTH_MODE is unset or invalid, and allows explicit DISABLED or REQUIRED", async () => {
    delete process.env.AUTH_MODE;
    assert.equal(resolveAuthMode().ok, false);
    const unsetRes = await handler(makeAuthedEvent("GET", "/needs"));
    assert.equal(unsetRes.statusCode, 500);
    assert.equal(JSON.parse(unsetRes.body).error.code, "INVALID_AUTH_CONFIG");

    process.env.AUTH_MODE = "DISABLED";
    assert.deepEqual(resolveAuthMode(), { ok: true, mode: "DISABLED" });

    process.env.AUTH_MODE = "required";
    assert.deepEqual(resolveAuthMode(), { ok: true, mode: "REQUIRED" });

    process.env.AUTH_MODE = "OPTIONAL";
    assert.equal(resolveAuthMode().ok, false);

    const res = await handler(makeAuthedEvent("GET", "/needs"));
    assert.equal(res.statusCode, 500);
    assert.equal(JSON.parse(res.body).error.code, "INVALID_AUTH_CONFIG");
  });

  it("fails closed in REQUIRED mode when COGNITO_ISSUER or COGNITO_APP_CLIENT_ID is missing or non-HTTPS", async () => {
    process.env.AUTH_MODE = "REQUIRED";
    delete process.env.COGNITO_ISSUER;
    delete process.env.COGNITO_APP_CLIENT_ID;
    assert.equal((await handler(makeAuthedEvent("GET", "/needs"))).statusCode, 500);

    process.env.COGNITO_ISSUER = "http://insecure.example/pool";
    process.env.COGNITO_APP_CLIENT_ID = "client-123";
    assert.equal((await handler(makeAuthedEvent("GET", "/needs"))).statusCode, 500);

    process.env.COGNITO_ISSUER = "https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_POOL";
    delete process.env.COGNITO_APP_CLIENT_ID;
    assert.equal((await handler(makeAuthedEvent("GET", "/needs"))).statusCode, 500);
  });

  it("includes Authorization in OPTIONS CORS preflight headers while preserving origin", async () => {
    const res = await handler(makeAuthedEvent("OPTIONS", "/needs"));
    assert.equal(res.statusCode, 200);
    assert.equal(
      res.headers["Access-Control-Allow-Origin"],
      "https://blanket-run-z33xul.amplify.app"
    );
    assert.ok(res.headers["Access-Control-Allow-Headers"].includes("Authorization"));
    assert.ok(res.headers["Access-Control-Allow-Headers"].includes("Content-Type"));
  });

  it("rejects missing claims, id tokens, wrong issuer, wrong client, missing/expired exp, and malformed groups with 401", async () => {
    enableRequiredAuth();

    const missing = await handler(makeAuthedEvent("GET", "/needs"));
    assert.equal(missing.statusCode, 401);

    const idToken = await handler(
      makeAuthedEvent("GET", "/needs", {
        claims: makeJwtClaims({ sub: "u1", tokenUse: "id", groups: ["VOLUNTEER"] }),
      })
    );
    assert.equal(idToken.statusCode, 401);
    assert.equal(JSON.parse(idToken.body).error.code, "INVALID_TOKEN_TYPE");

    const badIssuer = await handler(
      makeAuthedEvent("GET", "/needs", {
        claims: makeJwtClaims({ sub: "u1", iss: "https://evil.example", groups: ["VOLUNTEER"] }),
      })
    );
    assert.equal(badIssuer.statusCode, 401);
    assert.equal(JSON.parse(badIssuer.body).error.code, "INVALID_ISSUER");

    const badClient = await handler(
      makeAuthedEvent("GET", "/needs", {
        claims: makeJwtClaims({ sub: "u1", clientId: "other-client", groups: ["VOLUNTEER"] }),
      })
    );
    assert.equal(badClient.statusCode, 401);
    assert.equal(JSON.parse(badClient.body).error.code, "INVALID_CLIENT");

    const expired = await handler(
      makeAuthedEvent("GET", "/needs", {
        claims: makeJwtClaims({
          sub: "u1",
          exp: Math.floor(Date.now() / 1000) - 10,
          groups: ["VOLUNTEER"],
        }),
      })
    );
    assert.equal(expired.statusCode, 401);
    assert.equal(JSON.parse(expired.body).error.code, "TOKEN_EXPIRED");

    const missingExpClaims = makeJwtClaims({ sub: "u1", groups: ["VOLUNTEER"] });
    delete missingExpClaims.exp;
    const missingExp = await handler(
      makeAuthedEvent("GET", "/needs", { claims: missingExpClaims })
    );
    assert.equal(missingExp.statusCode, 401);
    assert.equal(JSON.parse(missingExp.body).error.code, "TOKEN_EXPIRED");

    const badGroups = await handler(
      makeAuthedEvent("GET", "/needs", {
        claims: makeJwtClaims({ sub: "u1", groups: { role: "ADMIN" } }),
      })
    );
    assert.equal(badGroups.statusCode, 401);
    assert.equal(JSON.parse(badGroups.body).error.code, "INVALID_GROUPS_CLAIM");
  });

  it("keeps GET /health accessible even in REQUIRED mode without claims", async () => {
    enableRequiredAuth();
    const res = await handler(makeAuthedEvent("GET", "/health"));
    assert.equal(res.statusCode, 200);
  });
});

describe("Phase 15 — RBAC, Ownership, and Legacy Record Enforcement", () => {
  it("enforces role permissions and blocks client-supplied ownership fields", async () => {
    enableRequiredAuth();
    const volunteer = makeJwtClaims({ sub: "vol-1", groups: "[VOLUNTEER]" });
    const shelter = makeJwtClaims({ sub: "sh-1", groups: ["SHELTER"] });
    const collection = makeJwtClaims({ sub: "col-1", groups: ["COLLECTION"] });

    assert.equal(
      (
        await handler(
          makeAuthedEvent("POST", "/needs", {
            claims: volunteer,
            body: { shelterName: "S", item: "BLANKETS", quantity: 10, urgency: "HIGH" },
          })
        )
      ).statusCode,
      403
    );

    assert.equal(
      (
        await handler(
          makeAuthedEvent("POST", "/stock", {
            claims: shelter,
            body: { collectionPoint: "C", item: "BLANKETS", quantity: 10 },
          })
        )
      ).statusCode,
      403
    );

    assert.equal(
      (
        await handler(
          makeAuthedEvent("POST", "/claims", {
            claims: collection,
            body: { needId: "n-1", stockId: "s-1", quantity: 5 },
          })
        )
      ).statusCode,
      403
    );

    const spoofNeed = await handler(
      makeAuthedEvent("POST", "/needs", {
        claims: shelter,
        body: {
          shelterName: "S",
          item: "BLANKETS",
          quantity: 10,
          urgency: "HIGH",
          ownerUserId: "victim-sub",
        },
      })
    );
    assert.equal(spoofNeed.statusCode, 400);
    assert.equal(JSON.parse(spoofNeed.body).error.code, "INVALID_FIELD");
  });

  it("enforces cross-user ownership and conditional guards on needs, stock, and claims", async () => {
    enableRequiredAuth();
    const shelterA = makeJwtClaims({ sub: "sh-a", groups: ["SHELTER"] });
    const shelterB = makeJwtClaims({ sub: "sh-b", groups: ["SHELTER"] });
    const colB = makeJwtClaims({ sub: "col-b", groups: ["COLLECTION"] });
    const volB = makeJwtClaims({ sub: "vol-b", groups: ["VOLUNTEER"] });
    const admin = makeJwtClaims({ sub: "adm-1", groups: ["ADMIN"] });

    let capturedCondition = "";
    mock.method(docClient, "send", async (cmd) => {
      if (cmd.constructor.name === "GetCommand") {
        if (cmd.input.TableName === TABLES.NEEDS) {
          return {
            Item: {
              id: "need-a",
              shelterName: "Hope A",
              item: "BLANKETS",
              quantity: 20,
              allocatedQuantity: 0,
              remainingQuantity: 20,
              deliveredQuantity: 0,
              urgency: "HIGH",
              ownerUserId: "sh-a",
            },
          };
        }
        if (cmd.input.TableName === TABLES.STOCK) {
          return {
            Item: {
              id: "stock-a",
              collectionPoint: "Hub A",
              item: "BLANKETS",
              quantity: 20,
              availableQuantity: 20,
              ownerUserId: "col-a",
            },
          };
        }
        return {
          Item: {
            id: "claim-a",
            needId: "need-a",
            stockId: "stock-a",
            item: "BLANKETS",
            quantity: 5,
            status: "CLAIMED",
            volunteerUserId: "vol-a",
          },
        };
      }
      if (cmd.constructor.name === "TransactWriteCommand") {
        capturedCondition = cmd.input.TransactItems[0].Update.ConditionExpression;
        return {};
      }
      return {};
    });

    assert.equal(
      (
        await handler(
          makeAuthedEvent("PATCH", "/needs/need-a", {
            claims: shelterB,
            body: { urgency: "LOW" },
          })
        )
      ).statusCode,
      403
    );

    assert.equal(
      (
        await handler(
          makeAuthedEvent("PATCH", "/stock/stock-a", {
            claims: colB,
            body: { quantity: 25 },
          })
        )
      ).statusCode,
      403
    );

    assert.equal(
      (
        await handler(
          makeAuthedEvent("PATCH", "/claims/claim-a", {
            claims: volB,
            body: { status: "PICKED_UP" },
          })
        )
      ).statusCode,
      403
    );

    // Owner update includes DynamoDB conditional ownership expression
    const ownerRes = await handler(
      makeAuthedEvent("PATCH", "/needs/need-a", {
        claims: shelterA,
        body: { urgency: "LOW" },
      })
    );
    assert.equal(ownerRes.statusCode, 200);
    assert.ok(capturedCondition.includes("#ownerUserId = :actorUserId"));

    // Admin can manage legacy records without ownerUserId
    mock.restoreAll();
    mock.method(docClient, "send", async (cmd) => {
      if (cmd.constructor.name === "GetCommand") {
        return {
          Item: {
            id: "need-legacy",
            shelterName: "Legacy",
            item: "BLANKETS",
            quantity: 10,
            allocatedQuantity: 0,
            remainingQuantity: 10,
            deliveredQuantity: 0,
            urgency: "MEDIUM",
          },
        };
      }
      return {};
    });

    assert.equal(
      (
        await handler(
          makeAuthedEvent("PATCH", "/needs/need-legacy", {
            claims: shelterA,
            body: { isClosed: true },
          })
        )
      ).statusCode,
      403
    );
    assert.equal(
      (
        await handler(
          makeAuthedEvent("PATCH", "/needs/need-legacy", {
            claims: admin,
            body: { isClosed: true },
          })
        )
      ).statusCode,
      200
    );
  });
});

describe("Phase 15 — Privacy Redaction, Scoped Activity, and Notification Isolation", () => {
  it("redacts exact location for unrelated users across needs and recommendations, while revealing city", async () => {
    enableRequiredAuth();
    const volunteer = makeJwtClaims({ sub: "vol-other", groups: ["VOLUNTEER"] });
    const shelterOwner = makeJwtClaims({ sub: "sh-owner", groups: ["SHELTER"] });

    const needRecord = {
      id: "n-1",
      shelterName: "Hope",
      item: "BLANKETS",
      quantity: 20,
      allocatedQuantity: 0,
      remainingQuantity: 20,
      deliveredQuantity: 0,
      urgency: "HIGH",
      ownerUserId: "sh-owner",
      location: { address: "12 Secret St", city: "Jaipur", postalCode: "302006", latitude: 26.91, longitude: 75.78 },
      createdAt: "2026-12-19T10:00:00.000Z",
    };
    const stockRecord = {
      id: "s-1",
      collectionPoint: "Hub",
      item: "BLANKETS",
      quantity: 20,
      availableQuantity: 20,
      ownerUserId: "col-owner",
      location: { address: "99 Depot Rd", city: "Jaipur", postalCode: "302001", latitude: 26.92, longitude: 75.79 },
      createdAt: "2026-12-19T10:00:00.000Z",
    };

    mock.method(docClient, "send", async (cmd) => {
      if (cmd.input.TableName === TABLES.NEEDS) return { Items: [needRecord] };
      if (cmd.input.TableName === TABLES.STOCK) return { Items: [stockRecord] };
      return { Items: [] };
    });

    const needsRes = await handler(makeAuthedEvent("GET", "/needs", { claims: volunteer }));
    const volNeed = JSON.parse(needsRes.body).needs[0];
    assert.deepEqual(volNeed.location, { city: "Jaipur" });
    assert.equal(volNeed.ownerUserId, undefined);
    assert.equal(volNeed.canEdit, false);
    assert.equal(volNeed.canClose, false);

    const ownerNeedsRes = await handler(makeAuthedEvent("GET", "/needs", { claims: shelterOwner }));
    const ownerNeed = JSON.parse(ownerNeedsRes.body).needs[0];
    assert.equal(ownerNeed.location.address, "12 Secret St");
    assert.equal(ownerNeed.canEdit, true);
    assert.equal(ownerNeed.canClose, true);

    const stockRes = await handler(makeAuthedEvent("GET", "/stock", { claims: volunteer }));
    const volStock = JSON.parse(stockRes.body).stock[0];
    assert.equal(volStock.ownerUserId, undefined);
    assert.equal(volStock.canManage, false);

    const delivRes1 = await handler(
      makeAuthedEvent("GET", "/recommendations/deliveries", {
        claims: volunteer,
        queryStringParameters: { lat: "26.915", lng: "75.785" },
      })
    );
    const delivRes2 = await handler(
      makeAuthedEvent("GET", "/recommendations/deliveries", {
        claims: volunteer,
        queryStringParameters: { lat: "28.613", lng: "77.209" },
      })
    );
    const rec1 = JSON.parse(delivRes1.body).recommendations[0];
    const rec2 = JSON.parse(delivRes2.body).recommendations[0];
    assert.deepEqual(rec1.needLocation, { city: "Jaipur" });
    assert.deepEqual(rec1.stockLocation, { city: "Jaipur" });
    assert.equal(rec1.distanceKm, null);
    assert.equal(rec1.pickupLegKm, null);
    assert.equal(rec1.deliveryLegKm, null);
    assert.equal(rec1.proximitySource, "NEUTRAL_FALLBACK");
    // Repeated queries with different volunteer coordinates produce IDENTICAL results (no oracle!).
    assert.equal(rec1.priorityScore, rec2.priorityScore);
    assert.deepEqual(rec1.scoreBreakdown, rec2.scoreBreakdown);
    assert.equal(rec2.distanceKm, null);
  });

  it("scopes GET /activity to owned entities for non-admins and hides other actors' names", async () => {
    enableRequiredAuth();
    const shelterOwner = makeJwtClaims({ sub: "sh-1", groups: ["SHELTER"] });
    let capturedFilter = "";

    mock.method(docClient, "send", async (cmd) => {
      capturedFilter = cmd.input.FilterExpression || "";
      return {
        Items: [
          {
            id: "act-1",
            eventType: "CLAIM_CREATED",
            entityType: "CLAIM",
            entityId: "claim-1",
            needOwnerUserId: "sh-1",
            volunteerUserId: "vol-other",
            createdAt: "2026-12-19T12:00:00.000Z",
            metadata: { item: "BLANKETS", quantity: 5, reportedActorName: "Private Volunteer Name" },
          },
        ],
      };
    });

    const res = await handler(makeAuthedEvent("GET", "/activity", { claims: shelterOwner }));
    assert.equal(res.statusCode, 200);
    assert.ok(capturedFilter.includes("#needOwnerUserId = :viewerId"));
    const evt = JSON.parse(res.body).events[0];
    assert.equal(evt.metadata.reportedActorName, undefined);
    assert.equal(evt.needOwnerUserId, undefined);
  });

  it("isolates personal notifications and keeps broadcast read state independent per volunteer", async () => {
    enableRequiredAuth();
    process.env.NOTIFICATIONS_ENABLED = "true";

    const volA = makeJwtClaims({ sub: "vol-a", groups: ["VOLUNTEER"] });
    const volB = makeJwtClaims({ sub: "vol-b", groups: ["VOLUNTEER"] });
    const receipts = new Map();
    const broadcastItem = {
      recipientKey: "ROLE:ALL_VOLUNTEERS",
      sortKey: "2026-12-19T12:00:00.000Z#notif-b1",
      id: "notif-b1",
      eventId: "act-1",
      eventType: "NEED_CREATED",
      entityType: "NEED",
      entityId: "need-1",
      title: "New HIGH Need: BLANKETS",
      message: "Hope requested 10 BLANKETS.",
      isRead: false,
      createdAt: "2026-12-19T12:00:00.000Z",
    };

    mock.method(docClient, "send", async (cmd) => {
      const name = cmd.constructor.name;
      if (name === "QueryCommand") {
        const pk = cmd.input.ExpressionAttributeValues[":recipientKey"];
        const isReceiptQuery = Boolean(cmd.input.ExpressionAttributeValues[":skPrefix"]);
        if (pk === "ROLE:ALL_VOLUNTEERS") {
          return { Items: [broadcastItem] };
        }
        if (isReceiptQuery) {
          const item = receipts.get(pk);
          return { Items: item ? [item] : [] };
        }
        return { Items: [] };
      }
      if (name === "UpdateCommand") {
        const err = new Error("Not personal");
        err.name = "ConditionalCheckFailedException";
        throw err;
      }
      if (name === "GetCommand") {
        if (cmd.input.Key.recipientKey === "ROLE:ALL_VOLUNTEERS") {
          return { Item: broadcastItem };
        }
        return {};
      }
      if (name === "PutCommand") {
        receipts.set(cmd.input.Item.recipientKey, cmd.input.Item);
        return {};
      }
      return {};
    });

    // Volunteer A marks broadcast read (even if attempting to spoof recipientKey!)
    const markRes = await handler(
      makeAuthedEvent("PATCH", "/notifications/notif-b1", {
        claims: volA,
        body: {
          recipientKey: "ROLE:SHELTER:spoofed",
          createdAt: "2026-12-19T12:00:00.000Z",
          isRead: true,
        },
      })
    );
    assert.equal(markRes.statusCode, 200);
    assert.equal(JSON.parse(markRes.body).isRead, true);

    // Volunteer A sees it as read; Volunteer B MUST still see it as unread!
    const listA = await handler(
      makeAuthedEvent("GET", "/notifications", {
        claims: volA,
        queryStringParameters: { recipientKey: "ROLE:SHELTER:legacy-demo" },
      })
    );
    const listB = await handler(makeAuthedEvent("GET", "/notifications", { claims: volB }));
    const bodyA = JSON.parse(listA.body);
    assert.equal(bodyA.notifications[0].isRead, true);
    assert.equal(bodyA.unreadCount, 0);
    assert.equal(bodyA.isTruncated, false);
    assert.equal(bodyA.unreadCountIsExact, true);
    assert.ok(bodyA.paginationNote);
    assert.equal(JSON.parse(listB.body).notifications[0].isRead, false);
    assert.equal(JSON.parse(listB.body).unreadCount, 1);
    assert.equal(broadcastItem.isRead, false);
  });

  it("excludes READ# receipts via KeyCondition and reports explicit truncation flags", async () => {
    enableRequiredAuth();
    process.env.NOTIFICATIONS_ENABLED = "true";
    const vol = makeJwtClaims({ sub: "vol-trunc", groups: ["VOLUNTEER"] });
    const seenPersonalKeyConds = [];

    mock.method(docClient, "send", async (cmd) => {
      if (cmd.constructor.name === "QueryCommand") {
        const pk = cmd.input.ExpressionAttributeValues[":recipientKey"];
        const isReceipt = Boolean(cmd.input.ExpressionAttributeValues[":skPrefix"]);
        if (pk === "USER:vol-trunc" && !isReceipt) {
          seenPersonalKeyConds.push({
            expr: cmd.input.KeyConditionExpression,
            upper: cmd.input.ExpressionAttributeValues[":skUpper"],
          });
          return {
            Items: [],
            LastEvaluatedKey: { recipientKey: pk, sortKey: "2026-12-19T10:00:00.000Z#notif-1" },
          };
        }
        return { Items: [] };
      }
      return {};
    });

    const res = await handler(
      makeAuthedEvent("GET", "/notifications", {
        claims: vol,
        queryStringParameters: { limit: "10" },
      })
    );
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.isTruncated, true);
    assert.equal(body.hasMore, true);
    assert.equal(body.personalTruncated, true);
    assert.equal(body.broadcastTruncated, false);
    assert.equal(body.receiptsTruncated, false);
    assert.equal(body.unreadCountIsExact, false);
    assert.equal(seenPersonalKeyConds[0].upper, "READ");
    assert.ok(seenPersonalKeyConds[0].expr.includes("#sortKey < :skUpper"));
  });
});
