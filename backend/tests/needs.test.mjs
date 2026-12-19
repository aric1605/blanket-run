import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import {
  GetCommand,
  ScanCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { TABLES, docClient } from "../db.mjs";
import { handler } from "../index.mjs";
import { deriveNeedStatus } from "../routes/needs.mjs";

function makeEvent(method, rawPath, body) {
  return {
    version: "2.0",
    rawPath,
    requestContext: {
      http: { method, path: rawPath },
    },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  };
}

function makeTransactionCanceled(codes) {
  const err = new Error("Transaction cancelled");
  err.name = "TransactionCanceledException";
  err.CancellationReasons = codes.map((Code) => ({ Code }));
  return err;
}

function assertAllExpressionTokensUsed(input) {
  const combined = [input.UpdateExpression || "", input.ConditionExpression || ""].join(" ");
  for (const nameToken of Object.keys(input.ExpressionAttributeNames || {})) {
    assert.ok(
      combined.includes(nameToken),
      `Unused ExpressionAttributeName '${nameToken}' in: ${combined}`
    );
  }
  for (const valueToken of Object.keys(input.ExpressionAttributeValues || {})) {
    assert.ok(
      combined.includes(valueToken),
      `Unused ExpressionAttributeValue '${valueToken}' in: ${combined}`
    );
  }
}

afterEach(() => {
  mock.restoreAll();
});

describe("deriveNeedStatus", () => {
  it("applies the exact priority order specified in Part 3.1", () => {
    assert.equal(
      deriveNeedStatus({ quantity: 40, allocatedQuantity: 40, deliveredQuantity: 40 }),
      "FULFILLED"
    );
    assert.equal(
      deriveNeedStatus({ quantity: 40, allocatedQuantity: 40, deliveredQuantity: 10 }),
      "FULLY_RESERVED"
    );
    assert.equal(
      deriveNeedStatus({ quantity: 40, allocatedQuantity: 10, deliveredQuantity: 0 }),
      "PARTIALLY_RESERVED"
    );
    assert.equal(
      deriveNeedStatus({ quantity: 40, allocatedQuantity: 0, deliveredQuantity: 0 }),
      "OPEN"
    );
    assert.equal(
      deriveNeedStatus({
        quantity: 40,
        allocatedQuantity: 10,
        deliveredQuantity: 0,
        isClosed: true,
      }),
      "CLOSED"
    );
    assert.equal(
      deriveNeedStatus({
        quantity: 40,
        allocatedQuantity: 40,
        deliveredQuantity: 40,
        isClosed: true,
      }),
      "FULFILLED"
    );
  });
});

describe("GET /needs", () => {
  it("scans all pages, derives status, and sorts by urgency then newest first", async () => {
    const pages = [
      {
        Items: [
          {
            id: "need-low",
            shelterName: "South Shelter",
            item: "FOOD",
            quantity: 20,
            allocatedQuantity: 20,
            remainingQuantity: 0,
            deliveredQuantity: 20,
            urgency: "LOW",
            createdAt: "2026-12-19T12:00:00.000Z",
            updatedAt: "2026-12-19T12:00:00.000Z",
          },
          {
            id: "need-high-old",
            shelterName: "Old High Shelter",
            item: "BLANKETS",
            quantity: 40,
            allocatedQuantity: 0,
            remainingQuantity: 40,
            deliveredQuantity: 0,
            urgency: "HIGH",
            createdAt: "2026-12-19T09:00:00.000Z",
            updatedAt: "2026-12-19T09:00:00.000Z",
          },
        ],
        LastEvaluatedKey: { id: "need-high-old" },
      },
      {
        Items: [
          {
            id: "need-high-new",
            shelterName: "Hope Shelter",
            item: "BLANKETS",
            quantity: 40,
            allocatedQuantity: 10,
            remainingQuantity: 30,
            deliveredQuantity: 0,
            urgency: "HIGH",
            createdAt: "2026-12-19T11:00:00.000Z",
            updatedAt: "2026-12-19T11:00:00.000Z",
          },
          {
            id: "need-med",
            shelterName: "East Shelter",
            item: "JACKETS",
            quantity: 15,
            allocatedQuantity: 15,
            remainingQuantity: 0,
            deliveredQuantity: 5,
            urgency: "MEDIUM",
            createdAt: "2026-12-19T10:00:00.000Z",
            updatedAt: "2026-12-19T10:00:00.000Z",
          },
        ],
      },
    ];

    let callIndex = 0;
    mock.method(docClient, "send", async (command) => {
      assert.ok(command instanceof ScanCommand);
      assert.equal(command.input.TableName, TABLES.NEEDS);
      if (callIndex === 1) {
        assert.deepEqual(command.input.ExclusiveStartKey, { id: "need-high-old" });
      }
      return pages[callIndex++];
    });

    const res = await handler(makeEvent("GET", "/needs"));
    assert.equal(res.statusCode, 200);
    assert.equal(callIndex, 2);
    const body = JSON.parse(res.body);
    assert.ok(Array.isArray(body.needs));
    assert.deepEqual(
      body.needs.map((n) => [n.id, n.status]),
      [
        ["need-high-new", "PARTIALLY_RESERVED"],
        ["need-high-old", "OPEN"],
        ["need-med", "FULLY_RESERVED"],
        ["need-low", "FULFILLED"],
      ]
    );
  });

  it("returns { needs: [] } when there are no needs", async () => {
    mock.method(docClient, "send", async () => ({ Items: [] }));
    const res = await handler(makeEvent("GET", "/needs"));
    assert.equal(res.statusCode, 200);
    assert.deepEqual(JSON.parse(res.body), { needs: [] });
  });
});

describe("POST /needs", () => {
  it("creates a need and NEED_CREATED activity event atomically without storing status", async () => {
    let savedCommand;
    mock.method(docClient, "send", async (command) => {
      savedCommand = command;
      return {};
    });

    const res = await handler(
      makeEvent("POST", "/needs", {
        shelterName: "  Hope Shelter  ",
        item: "BLANKETS",
        quantity: 40,
        urgency: "HIGH",
      })
    );

    assert.equal(res.statusCode, 201);
    assert.ok(savedCommand instanceof TransactWriteCommand);
    assert.equal(savedCommand.input.TransactItems.length, 2);

    const [needTx, activityTx] = savedCommand.input.TransactItems;
    assert.equal(needTx.Put.TableName, TABLES.NEEDS);
    assert.equal(needTx.Put.ConditionExpression, "attribute_not_exists(#id)");
    assertAllExpressionTokensUsed(needTx.Put);

    assert.equal(activityTx.Put.TableName, TABLES.ACTIVITY);
    assert.equal(activityTx.Put.Item.eventType, "NEED_CREATED");
    assert.equal(activityTx.Put.Item.entityType, "NEED");
    assert.equal(activityTx.Put.Item.entityId, needTx.Put.Item.id);
    assert.match(activityTx.Put.Item.id, /^act-[0-9a-f-]{36}$/);

    const stored = needTx.Put.Item;
    assert.equal("status" in stored, false, "status must NOT be stored in DynamoDB");
    assert.match(stored.id, /^need-[0-9a-f]{8}$/);
    assert.equal(stored.shelterName, "Hope Shelter");
    assert.equal(stored.item, "BLANKETS");
    assert.equal(stored.quantity, 40);
    assert.equal(stored.allocatedQuantity, 0);
    assert.equal(stored.remainingQuantity, 40);
    assert.equal(stored.deliveredQuantity, 0);
    assert.equal(stored.urgency, "HIGH");
    assert.ok(!Number.isNaN(Date.parse(stored.createdAt)));
    assert.equal(stored.createdAt, stored.updatedAt);

    const responseBody = JSON.parse(res.body);
    assert.equal(responseBody.status, "OPEN");
    assert.equal(responseBody.id, stored.id);
  });

  it("rejects invalid inputs with HTTP 400 and does not write to DynamoDB", async () => {
    const sendMock = mock.method(docClient, "send", async () => {
      throw new Error("Should not call DynamoDB");
    });

    const invalidBodies = [
      undefined,
      "{not json",
      { shelterName: "   ", item: "BLANKETS", quantity: 10, urgency: "HIGH" },
      { shelterName: "Hope", item: "blankets", quantity: 10, urgency: "HIGH" },
      { shelterName: "Hope", item: "TENTS", quantity: 10, urgency: "HIGH" },
      { shelterName: "Hope", item: "BLANKETS", quantity: 0, urgency: "HIGH" },
      { shelterName: "Hope", item: "BLANKETS", quantity: -5, urgency: "HIGH" },
      { shelterName: "Hope", item: "BLANKETS", quantity: 10.5, urgency: "HIGH" },
      { shelterName: "Hope", item: "BLANKETS", quantity: "10", urgency: "HIGH" },
      { shelterName: "Hope", item: "BLANKETS", quantity: 10001, urgency: "HIGH" },
      { shelterName: "Hope", item: "BLANKETS", quantity: 10, urgency: "URGENT" },
    ];

    for (const body of invalidBodies) {
      const res = await handler(makeEvent("POST", "/needs", body));
      assert.equal(res.statusCode, 400);
      assert.ok(JSON.parse(res.body).error.code);
    }
    assert.equal(sendMock.mock.callCount(), 0);
  });

  it("returns 409 DUPLICATE_ID on conditional Put failure", async () => {
    mock.method(docClient, "send", async () => {
      throw makeTransactionCanceled(["ConditionalCheckFailed", "None"]);
    });

    const res = await handler(
      makeEvent("POST", "/needs", {
        shelterName: "Hope Shelter",
        item: "BLANKETS",
        quantity: 40,
        urgency: "HIGH",
      })
    );
    assert.equal(res.statusCode, 409);
    assert.equal(JSON.parse(res.body).error.code, "DUPLICATE_ID");
  });
});

describe("PATCH /needs/{id}", () => {
  const baseNeed = {
    id: "need-9f3a1c",
    shelterName: "Hope Shelter",
    item: "BLANKETS",
    quantity: 40,
    allocatedQuantity: 10,
    remainingQuantity: 30,
    deliveredQuantity: 0,
    urgency: "HIGH",
    createdAt: "2026-12-19T10:00:00.000Z",
    updatedAt: "2026-12-19T10:10:00.000Z",
  };

  it("increases quantity and emits NEED_UPDATED atomically via TransactWriteCommand", async () => {
    let txCmd;
    let getCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        getCount += 1;
        return getCount === 1
          ? { Item: { ...baseNeed } }
          : {
              Item: {
                ...baseNeed,
                quantity: 50,
                remainingQuantity: 40,
                urgency: "MEDIUM",
              },
            };
      }
      assert.ok(command instanceof TransactWriteCommand);
      txCmd = command;
      return {};
    });

    const res = await handler(
      makeEvent("PATCH", "/needs/need-9f3a1c", { quantity: 50, urgency: "MEDIUM" })
    );
    assert.equal(res.statusCode, 200);
    assert.equal(txCmd.input.TransactItems.length, 2);

    const [needTx, activityTx] = txCmd.input.TransactItems;
    assertAllExpressionTokensUsed(needTx.Update);
    assert.equal(needTx.Update.UpdateExpression.includes("status"), false);
    assert.equal(needTx.Update.ExpressionAttributeValues[":delta"], 10);
    assert.equal(needTx.Update.ExpressionAttributeValues[":expectedQuantity"], 40);
    assert.equal(needTx.Update.ExpressionAttributeValues[":newQuantity"], 50);
    assert.ok(needTx.Update.ConditionExpression.includes("#deliveredQuantity <= :newQuantity"));

    assert.equal(activityTx.Put.TableName, TABLES.ACTIVITY);
    assert.equal(activityTx.Put.Item.eventType, "NEED_UPDATED");

    const body = JSON.parse(res.body);
    assert.equal(body.quantity, 50);
    assert.equal(body.remainingQuantity, 40);
    assert.equal(body.urgency, "MEDIUM");
    assert.equal(body.status, "PARTIALLY_RESERVED");
  });

  it("decreases quantity safely when staying at or above allocatedQuantity", async () => {
    let txCmd;
    let getCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        getCount += 1;
        return getCount === 1
          ? { Item: { ...baseNeed } }
          : { Item: { ...baseNeed, quantity: 10, remainingQuantity: 0 } };
      }
      txCmd = command;
      return {};
    });

    const res = await handler(makeEvent("PATCH", "/needs/need-9f3a1c", { quantity: 10 }));
    assert.equal(res.statusCode, 200);
    const [needTx] = txCmd.input.TransactItems;
    assertAllExpressionTokensUsed(needTx.Update);
    assert.equal(needTx.Update.ExpressionAttributeValues[":decrease"], 30);
    assert.ok(needTx.Update.ConditionExpression.includes("#remainingQuantity >= :decrease"));
    assert.equal(JSON.parse(res.body).status, "FULLY_RESERVED");
  });

  it("updates urgency only in a 2-item transaction with NEED_UPDATED", async () => {
    let txCmd;
    let getCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        getCount += 1;
        return getCount === 1
          ? { Item: { ...baseNeed } }
          : { Item: { ...baseNeed, urgency: "LOW" } };
      }
      assert.ok(command instanceof TransactWriteCommand);
      txCmd = command;
      return {};
    });

    const res = await handler(makeEvent("PATCH", "/needs/need-9f3a1c", { urgency: "LOW" }));
    assert.equal(res.statusCode, 200);
    assert.equal(txCmd.input.TransactItems.length, 2);
    assertAllExpressionTokensUsed(txCmd.input.TransactItems[0].Update);
    assert.equal(txCmd.input.TransactItems[1].Put.Item.eventType, "NEED_UPDATED");
    assert.equal(JSON.parse(res.body).urgency, "LOW");
  });

  it("skips transaction and emits NO activity event for genuine no-op updates", async () => {
    let txCalled = false;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof TransactWriteCommand) {
        txCalled = true;
        throw new Error("Should not write on no-op");
      }
      return { Item: { ...baseNeed } };
    });

    const res1 = await handler(makeEvent("PATCH", "/needs/need-9f3a1c", { urgency: "HIGH" }));
    const res2 = await handler(
      makeEvent("PATCH", "/needs/need-9f3a1c", { quantity: 40, urgency: "HIGH" })
    );
    assert.equal(res1.statusCode, 200);
    assert.equal(res2.statusCode, 200);
    assert.equal(txCalled, false);
  });

  it("rejects reduction below allocatedQuantity with 409 without sending transaction", async () => {
    const calls = [];
    mock.method(docClient, "send", async (command) => {
      calls.push(command);
      return { Item: { ...baseNeed } };
    });

    const res = await handler(makeEvent("PATCH", "/needs/need-9f3a1c", { quantity: 5 }));
    assert.equal(res.statusCode, 409);
    assert.equal(JSON.parse(res.body).error.code, "INVALID_QUANTITY_REDUCTION");
    assert.equal(calls.length, 1);
    assert.ok(calls[0] instanceof GetCommand);
  });

  it("returns 404 NEED_NOT_FOUND when need does not exist", async () => {
    mock.method(docClient, "send", async () => ({ Item: undefined }));
    const res = await handler(makeEvent("PATCH", "/needs/need-missing", { quantity: 20 }));
    assert.equal(res.statusCode, 404);
    assert.equal(JSON.parse(res.body).error.code, "NEED_NOT_FOUND");
  });

  it("returns 404 NEED_NOT_FOUND on urgency-only update when item does not exist", async () => {
    mock.method(docClient, "send", async () => ({ Item: undefined }));
    const res = await handler(makeEvent("PATCH", "/needs/need-missing", { urgency: "LOW" }));
    assert.equal(res.statusCode, 404);
    assert.equal(JSON.parse(res.body).error.code, "NEED_NOT_FOUND");
  });

  it("closes a need conditionally with isClosed=true and emits NEED_CLOSED once", async () => {
    let txCmd;
    let getCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        getCount += 1;
        return getCount === 1
          ? { Item: { ...baseNeed } }
          : { Item: { ...baseNeed, isClosed: true, closedAt: txCmd.input.TransactItems[0].Update.ExpressionAttributeValues[":now"] } };
      }
      txCmd = command;
      return {};
    });

    const res = await handler(makeEvent("PATCH", "/needs/need-9f3a1c", { isClosed: true }));
    assert.equal(res.statusCode, 200);
    assert.equal(txCmd.input.TransactItems.length, 2);
    const [needTx, activityTx] = txCmd.input.TransactItems;
    assertAllExpressionTokensUsed(needTx.Update);
    assert.equal(needTx.Update.UpdateExpression.includes("allocatedQuantity"), false);
    assert.equal(needTx.Update.UpdateExpression.includes("deliveredQuantity"), false);
    assert.equal(needTx.Update.UpdateExpression.includes("status"), false);
    assert.ok(needTx.Update.ConditionExpression.includes("attribute_not_exists(#isClosed) OR #isClosed = :false"));
    assert.equal(activityTx.Put.TableName, TABLES.ACTIVITY);
    assert.equal(activityTx.Put.Item.eventType, "NEED_CLOSED");

    const body = JSON.parse(res.body);
    assert.equal(body.isClosed, true);
    assert.ok(body.closedAt);
    assert.equal(body.status, "CLOSED");
    assert.equal(body.allocatedQuantity, 10);
  });

  it("handles simultaneous closure requests idempotently with only ONE NEED_CLOSED event", async () => {
    const db = { need: { ...baseNeed }, events: [] };

    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        assert.equal(command.input.ConsistentRead, true);
        return { Item: { ...db.need } };
      }
      if (command instanceof TransactWriteCommand) {
        if (db.need.isClosed === true) {
          throw makeTransactionCanceled(["ConditionalCheckFailed", "None"]);
        }
        const [needTx, activityTx] = command.input.TransactItems;
        db.need = {
          ...db.need,
          isClosed: true,
          closedAt: needTx.Update.ExpressionAttributeValues[":now"],
          updatedAt: needTx.Update.ExpressionAttributeValues[":now"],
        };
        db.events.push(activityTx.Put.Item);
        return {};
      }
      throw new Error("Unexpected command");
    });

    const [res1, res2] = await Promise.all([
      handler(makeEvent("PATCH", "/needs/need-9f3a1c", { isClosed: true })),
      handler(makeEvent("PATCH", "/needs/need-9f3a1c", { isClosed: true })),
    ]);

    assert.equal(res1.statusCode, 200);
    assert.equal(res2.statusCode, 200);
    assert.equal(JSON.parse(res1.body).closedAt, JSON.parse(res2.body).closedAt);
    assert.equal(db.events.length, 1);
    assert.equal(db.events[0].eventType, "NEED_CLOSED");
  });

  it("rejects editing a need whose allocatedQuantity is below deliveredQuantity", async () => {
    mock.method(docClient, "send", async () => ({
      Item: { ...baseNeed, allocatedQuantity: 5, deliveredQuantity: 10 },
    }));
    const res = await handler(makeEvent("PATCH", "/needs/need-9f3a1c", { quantity: 50 }));
    assert.equal(res.statusCode, 409);
    assert.equal(JSON.parse(res.body).error.code, "INVALID_QUANTITY_INVARIANT");
  });

  it("rejects editing quantity or urgency on a closed need with 409 NEED_CLOSED", async () => {
    mock.method(docClient, "send", async () => ({ Item: { ...baseNeed, isClosed: true } }));
    const qtyRes = await handler(makeEvent("PATCH", "/needs/need-9f3a1c", { quantity: 50 }));
    assert.equal(qtyRes.statusCode, 409);
    assert.equal(JSON.parse(qtyRes.body).error.code, "NEED_CLOSED");

    const urgRes = await handler(makeEvent("PATCH", "/needs/need-9f3a1c", { urgency: "LOW" }));
    assert.equal(urgRes.statusCode, 409);
    assert.equal(JSON.parse(urgRes.body).error.code, "NEED_CLOSED");
  });

  it("rejects isClosed=false and mixing isClosed with quantity or urgency with 400", async () => {
    const sendMock = mock.method(docClient, "send", async () => {
      throw new Error("Should not call DynamoDB");
    });
    for (const body of [
      { isClosed: false },
      { isClosed: "true" },
      { isClosed: true, urgency: "LOW" },
      { isClosed: true, quantity: 50 },
    ]) {
      const res = await handler(makeEvent("PATCH", "/needs/need-9f3a1c", body));
      assert.equal(res.statusCode, 400);
    }
    assert.equal(sendMock.mock.callCount(), 0);
  });

  it("classifies TransactionCanceledException after concurrent claim as 409 INVALID_QUANTITY_REDUCTION", async () => {
    let getCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        getCount += 1;
        return getCount === 1
          ? { Item: { ...baseNeed } }
          : { Item: { ...baseNeed, allocatedQuantity: 30, remainingQuantity: 10 } };
      }
      throw makeTransactionCanceled(["ConditionalCheckFailed", "None"]);
    });

    const res = await handler(makeEvent("PATCH", "/needs/need-9f3a1c", { quantity: 25 }));
    assert.equal(res.statusCode, 409);
    assert.equal(JSON.parse(res.body).error.code, "INVALID_QUANTITY_REDUCTION");
  });

  it("classifies TransactionCanceledException after concurrent quantity edit as 409 CONFLICT", async () => {
    let getCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        getCount += 1;
        return getCount === 1
          ? { Item: { ...baseNeed, quantity: 40 } }
          : { Item: { ...baseNeed, quantity: 55, remainingQuantity: 45 } };
      }
      throw makeTransactionCanceled(["ConditionalCheckFailed", "None"]);
    });

    const res = await handler(makeEvent("PATCH", "/needs/need-9f3a1c", { quantity: 50 }));
    assert.equal(res.statusCode, 409);
    assert.equal(JSON.parse(res.body).error.code, "CONFLICT");
  });

  it("marks response as estimated when post-commit read fails without failing the mutation", async () => {
    const warnSpy = mock.method(console, "warn", () => {});
    mock.method(docClient, "send", async (command) => {
      if (command instanceof TransactWriteCommand) return {};
      if (command.input.ConsistentRead === true) {
        throw new Error("Transient read timeout");
      }
      return { Item: { ...baseNeed } };
    });

    const res = await handler(makeEvent("PATCH", "/needs/need-9f3a1c", { quantity: 50 }));
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.quantity, 50);
    assert.equal(body.isEstimated, true);
    assert.equal(body.refreshRecommended, true);
    assert.equal(warnSpy.mock.callCount(), 1);
  });

  it("classifies activity Put failure as 409 ACTIVITY_CONFLICT and infra errors as 500", async () => {
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) return { Item: { ...baseNeed } };
      throw makeTransactionCanceled(["None", "ConditionalCheckFailed"]);
    });
    const actRes = await handler(makeEvent("PATCH", "/needs/need-9f3a1c", { quantity: 50 }));
    assert.equal(actRes.statusCode, 409);
    assert.equal(JSON.parse(actRes.body).error.code, "ACTIVITY_CONFLICT");

    for (const errName of ["ResourceNotFoundException", "AccessDeniedException"]) {
      mock.restoreAll();
      mock.method(console, "error", () => {});
      mock.method(docClient, "send", async (command) => {
        if (command instanceof GetCommand) return { Item: { ...baseNeed } };
        const err = new Error(`Simulated ${errName}`);
        err.name = errName;
        throw err;
      });
      const res500 = await handler(makeEvent("PATCH", "/needs/need-9f3a1c", { quantity: 50 }));
      assert.equal(res500.statusCode, 500);
      assert.equal(JSON.parse(res500.body).error.code, "INTERNAL_ERROR");
    }
  });

  it("classifies TransactionCanceledException after concurrent delete as 404 NEED_NOT_FOUND", async () => {
    let getCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        getCount += 1;
        return getCount === 1 ? { Item: { ...baseNeed } } : { Item: undefined };
      }
      throw makeTransactionCanceled(["ConditionalCheckFailed", "None"]);
    });

    const res = await handler(makeEvent("PATCH", "/needs/need-9f3a1c", { quantity: 50 }));
    assert.equal(res.statusCode, 404);
    assert.equal(JSON.parse(res.body).error.code, "NEED_NOT_FOUND");
  });

  it("rejects empty body, disallowed fields, invalid quantity/urgency, and whitespace id with 400", async () => {
    const sendMock = mock.method(docClient, "send", async () => {
      throw new Error("Should not call DynamoDB");
    });

    const badCases = [
      ["/needs/need-1", {}],
      ["/needs/need-1", { allocatedQuantity: 5 }],
      ["/needs/need-1", { deliveredQuantity: 5 }],
      ["/needs/need-1", { remainingQuantity: 5 }],
      ["/needs/need-1", { status: "FULFILLED" }],
      ["/needs/need-1", { item: "JACKETS" }],
      ["/needs/need-1", { quantity: 0 }],
      ["/needs/need-1", { urgency: "INVALID" }],
      ["/needs/bad%20id", { urgency: "LOW" }],
    ];

    for (const [path, body] of badCases) {
      const res = await handler(makeEvent("PATCH", path, body));
      assert.equal(res.statusCode, 400, `${path} ${JSON.stringify(body)} should return 400`);
    }
    assert.equal(sendMock.mock.callCount(), 0);
  });
});
