import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import {
  GetCommand,
  ScanCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { TABLES, docClient } from "../db.mjs";
import { handler } from "../index.mjs";

function makeEvent(method, rawPath, body, queryStringParameters) {
  return {
    version: "2.0",
    rawPath,
    ...(queryStringParameters ? { queryStringParameters } : {}),
    requestContext: {
      http: { method, path: rawPath },
    },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  };
}

function makeConditionalError() {
  const err = new Error("The conditional request failed");
  err.name = "ConditionalCheckFailedException";
  return err;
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

describe("GET /claims", () => {
  it("scans all pages and returns { claims: [...] } sorted newest first", async () => {
    const pages = [
      {
        Items: [
          {
            id: "claim-old",
            volunteerName: "Alex",
            createdAt: "2026-12-19T10:00:00.000Z",
          },
        ],
        LastEvaluatedKey: { id: "claim-old" },
      },
      {
        Items: [
          {
            id: "claim-new",
            volunteerName: "Sam",
            createdAt: "2026-12-19T11:00:00.000Z",
          },
        ],
      },
    ];

    let callIndex = 0;
    mock.method(docClient, "send", async (command) => {
      assert.ok(command instanceof ScanCommand);
      assert.equal(command.input.TableName, TABLES.CLAIMS);
      assert.equal(command.input.FilterExpression, undefined);
      if (callIndex === 1) {
        assert.deepEqual(command.input.ExclusiveStartKey, { id: "claim-old" });
      }
      return pages[callIndex++];
    });

    const res = await handler(makeEvent("GET", "/claims"));
    assert.equal(res.statusCode, 200);
    assert.equal(callIndex, 2);
    const body = JSON.parse(res.body);
    assert.deepEqual(
      body.claims.map((c) => c.id),
      ["claim-new", "claim-old"]
    );
  });

  it("filters by trimmed volunteerName across paginated scans", async () => {
    let callIndex = 0;
    mock.method(docClient, "send", async (command) => {
      assert.ok(command instanceof ScanCommand);
      assert.equal(command.input.FilterExpression, "#volunteerName = :volunteerName");
      assert.equal(command.input.ExpressionAttributeValues[":volunteerName"], "Alex");
      callIndex += 1;
      if (callIndex === 1) {
        return { Items: [], LastEvaluatedKey: { id: "page-1" } };
      }
      return {
        Items: [
          {
            id: "claim-alex",
            volunteerName: "Alex",
            createdAt: "2026-12-19T10:10:00.000Z",
          },
        ],
      };
    });

    const res = await handler(makeEvent("GET", "/claims", undefined, { volunteerName: "  Alex  " }));
    assert.equal(res.statusCode, 200);
    assert.equal(callIndex, 2);
    assert.deepEqual(
      JSON.parse(res.body).claims.map((c) => c.id),
      ["claim-alex"]
    );
  });

  it("rejects blank volunteerName query param with 400", async () => {
    const res = await handler(makeEvent("GET", "/claims", undefined, { volunteerName: "   " }));
    assert.equal(res.statusCode, 400);
    assert.equal(JSON.parse(res.body).error.code, "INVALID_INPUT");
  });

  it("returns { claims: [] } when there are no claims", async () => {
    mock.method(docClient, "send", async () => ({ Items: [] }));
    const res = await handler(makeEvent("GET", "/claims"));
    assert.equal(res.statusCode, 200);
    assert.deepEqual(JSON.parse(res.body), { claims: [] });
  });
});

describe("POST /claims", () => {
  const sampleNeed = {
    id: "need-9f3a1c",
    shelterName: "Hope Shelter",
    item: "BLANKETS",
    quantity: 40,
    allocatedQuantity: 0,
    remainingQuantity: 40,
    deliveredQuantity: 0,
    urgency: "HIGH",
  };

  const sampleStock = {
    id: "stock-2b7d44",
    collectionPoint: "Community Centre",
    item: "BLANKETS",
    quantity: 30,
    availableQuantity: 30,
  };

  it("executes a 3-item atomic TransactWriteCommand with denormalized names and returns 201", async () => {
    let txCommand;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        if (command.input.TableName === TABLES.NEEDS) return { Item: { ...sampleNeed } };
        if (command.input.TableName === TABLES.STOCK) return { Item: { ...sampleStock } };
      }
      if (command instanceof TransactWriteCommand) {
        txCommand = command;
        return {};
      }
      throw new Error("Unexpected command");
    });

    const res = await handler(
      makeEvent("POST", "/claims", {
        needId: "need-9f3a1c",
        stockId: "stock-2b7d44",
        volunteerName: "  Alex  ",
        quantity: 10,
      })
    );

    assert.equal(res.statusCode, 201);
    assert.ok(txCommand instanceof TransactWriteCommand);
    assert.equal(txCommand.input.TransactItems.length, 4);

    const [stockTx, needTx, claimTx, activityTx] = txCommand.input.TransactItems;
    assert.equal(activityTx.Put.TableName, TABLES.ACTIVITY);
    assert.equal(activityTx.Put.Item.eventType, "CLAIM_CREATED");
    assert.equal(activityTx.Put.Item.entityType, "CLAIM");
    assert.equal(activityTx.Put.Item.entityId, claimTx.Put.Item.id);
    assert.match(activityTx.Put.Item.id, /^act-[0-9a-f-]{36}$/);
    assert.equal(stockTx.Update.TableName, TABLES.STOCK);
    assertAllExpressionTokensUsed(stockTx.Update);
    assert.ok(stockTx.Update.ConditionExpression.includes("#availableQuantity >= :qty"));
    assert.ok(stockTx.Update.ConditionExpression.includes("#item = :item"));
    assert.equal(stockTx.Update.ExpressionAttributeValues[":qty"], 10);

    assert.equal(needTx.Update.TableName, TABLES.NEEDS);
    assertAllExpressionTokensUsed(needTx.Update);
    assert.ok(needTx.Update.ConditionExpression.includes("#remainingQuantity >= :qty"));
    assert.ok(needTx.Update.ConditionExpression.includes("#item = :item"));
    assert.equal(needTx.Update.UpdateExpression.includes("status"), false);

    assert.equal(claimTx.Put.TableName, TABLES.CLAIMS);
    assert.equal(claimTx.Put.ConditionExpression, "attribute_not_exists(#id)");
    assertAllExpressionTokensUsed(claimTx.Put);

    const createdClaim = JSON.parse(res.body);
    assert.match(createdClaim.id, /^claim-[0-9a-f]{8}$/);
    assert.equal(createdClaim.needId, "need-9f3a1c");
    assert.equal(createdClaim.stockId, "stock-2b7d44");
    assert.equal(createdClaim.shelterName, "Hope Shelter");
    assert.equal(createdClaim.collectionPoint, "Community Centre");
    assert.equal(createdClaim.volunteerName, "Alex");
    assert.equal(createdClaim.item, "BLANKETS");
    assert.equal(createdClaim.quantity, 10);
    assert.equal(createdClaim.status, "CLAIMED");
    assert.equal(createdClaim.createdAt, createdClaim.updatedAt);
  });

  it("rejects missing need/stock (404), item mismatch (400), and insufficient qty (409) before transaction", async () => {
    const scenarios = [
      { need: undefined, stock: sampleStock, status: 404, code: "NEED_NOT_FOUND" },
      { need: sampleNeed, stock: undefined, status: 404, code: "STOCK_NOT_FOUND" },
      {
        need: sampleNeed,
        stock: { ...sampleStock, item: "JACKETS" },
        status: 400,
        code: "ITEM_MISMATCH",
      },
      {
        need: sampleNeed,
        stock: { ...sampleStock, availableQuantity: 5 },
        status: 409,
        code: "INSUFFICIENT_STOCK",
      },
      {
        need: { ...sampleNeed, isClosed: true },
        stock: sampleStock,
        status: 409,
        code: "NEED_CLOSED",
      },
      {
        need: { ...sampleNeed, remainingQuantity: 5 },
        stock: sampleStock,
        status: 409,
        code: "INSUFFICIENT_REMAINING_NEED",
      },
    ];

    for (const s of scenarios) {
      mock.restoreAll();
      let txCalled = false;
      mock.method(docClient, "send", async (command) => {
        if (command instanceof TransactWriteCommand) {
          txCalled = true;
          throw new Error("Transaction should not be sent");
        }
        return command.input.TableName === TABLES.NEEDS
          ? { Item: s.need }
          : { Item: s.stock };
      });

      const res = await handler(
        makeEvent("POST", "/claims", {
          needId: "need-9f3a1c",
          stockId: "stock-2b7d44",
          volunteerName: "Alex",
          quantity: 10,
        })
      );
      assert.equal(res.statusCode, s.status);
      assert.equal(JSON.parse(res.body).error.code, s.code);
      assert.equal(txCalled, false);
    }
  });

  it("maps TransactionCanceledException reasons accurately to HTTP 409 codes", async () => {
    const cases = [
      { codes: ["ConditionalCheckFailed", "None", "None"], code: "INSUFFICIENT_STOCK" },
      { codes: ["None", "ConditionalCheckFailed", "None"], code: "INSUFFICIENT_REMAINING_NEED" },
      { codes: ["None", "None", "ConditionalCheckFailed"], code: "DUPLICATE_ID" },
      { codes: ["None", "None", "None", "ConditionalCheckFailed"], code: "ACTIVITY_CONFLICT" },
      { codes: ["TransactionConflict", "None", "None"], code: "CONFLICT" },
    ];

    for (const c of cases) {
      mock.restoreAll();
      mock.method(docClient, "send", async (command) => {
        if (command instanceof GetCommand) {
          return command.input.TableName === TABLES.NEEDS
            ? { Item: { ...sampleNeed } }
            : { Item: { ...sampleStock } };
        }
        throw makeTransactionCanceled(c.codes);
      });

      const res = await handler(
        makeEvent("POST", "/claims", {
          needId: "need-9f3a1c",
          stockId: "stock-2b7d44",
          volunteerName: "Alex",
          quantity: 10,
        })
      );
      assert.equal(res.statusCode, 409);
      assert.equal(JSON.parse(res.body).error.code, c.code);
    }
  });

  it("maps TransactionCanceledException reasons[1] to 409 NEED_CLOSED if need closed concurrently", async () => {
    let needGetCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        if (command.input.TableName === TABLES.NEEDS) {
          needGetCount += 1;
          return needGetCount === 1
            ? { Item: { ...sampleNeed } }
            : { Item: { ...sampleNeed, isClosed: true } };
        }
        return { Item: { ...sampleStock } };
      }
      throw makeTransactionCanceled(["None", "ConditionalCheckFailed", "None"]);
    });

    const res = await handler(
      makeEvent("POST", "/claims", {
        needId: "need-9f3a1c",
        stockId: "stock-2b7d44",
        volunteerName: "Alex",
        quantity: 10,
      })
    );
    assert.equal(res.statusCode, 409);
    assert.equal(JSON.parse(res.body).error.code, "NEED_CLOSED");
  });

  it("prevents concurrent over-reservation when two volunteers claim 20 each from stock of 30", async () => {
    const db = {
      need: { ...sampleNeed },
      stock: { ...sampleStock }, // availableQuantity = 30
      claims: new Map(),
    };

    // Simulate DynamoDB atomic serialization of TransactWriteCommand against in-memory state.
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        if (command.input.TableName === TABLES.NEEDS) return { Item: { ...db.need } };
        if (command.input.TableName === TABLES.STOCK) return { Item: { ...db.stock } };
      }
      if (command instanceof TransactWriteCommand) {
        const [stockTx, needTx, claimTx] = command.input.TransactItems;
        const qty = stockTx.Update.ExpressionAttributeValues[":qty"];
        const item = stockTx.Update.ExpressionAttributeValues[":item"];

        if (db.stock.availableQuantity < qty || db.stock.item !== item) {
          throw makeTransactionCanceled(["ConditionalCheckFailed", "None", "None"]);
        }
        if (db.need.remainingQuantity < qty || db.need.item !== item) {
          throw makeTransactionCanceled(["None", "ConditionalCheckFailed", "None"]);
        }
        if (db.claims.has(claimTx.Put.Item.id)) {
          throw makeTransactionCanceled(["None", "None", "ConditionalCheckFailed"]);
        }

        db.stock.availableQuantity -= qty;
        db.need.allocatedQuantity += qty;
        db.need.remainingQuantity -= qty;
        db.claims.set(claimTx.Put.Item.id, { ...claimTx.Put.Item });
        return {};
      }
      throw new Error("Unexpected command");
    });

    const [res1, res2] = await Promise.all([
      handler(
        makeEvent("POST", "/claims", {
          needId: "need-9f3a1c",
          stockId: "stock-2b7d44",
          volunteerName: "Alex",
          quantity: 20,
        })
      ),
      handler(
        makeEvent("POST", "/claims", {
          needId: "need-9f3a1c",
          stockId: "stock-2b7d44",
          volunteerName: "Jordan",
          quantity: 20,
        })
      ),
    ]);

    const statuses = [res1.statusCode, res2.statusCode].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);
    assert.equal(db.stock.availableQuantity, 10);
    assert.equal(db.need.allocatedQuantity, 20);
    assert.equal(db.need.remainingQuantity, 20);
    assert.equal(db.claims.size, 1);
  });

  it("rejects invalid request bodies with HTTP 400", async () => {
    const sendMock = mock.method(docClient, "send", async () => {
      throw new Error("Should not call DynamoDB");
    });

    const badBodies = [
      undefined,
      "{bad json",
      { needId: "need 1", stockId: "stock-1", volunteerName: "Alex", quantity: 5 },
      { needId: "need-1", stockId: "", volunteerName: "Alex", quantity: 5 },
      { needId: "need-1", stockId: "stock-1", volunteerName: "   ", quantity: 5 },
      { needId: "need-1", stockId: "stock-1", volunteerName: "Alex", quantity: 0 },
      { needId: "need-1", stockId: "stock-1", volunteerName: "Alex", quantity: 2.5 },
    ];

    for (const body of badBodies) {
      const res = await handler(makeEvent("POST", "/claims", body));
      assert.equal(res.statusCode, 400);
    }
    assert.equal(sendMock.mock.callCount(), 0);
  });
});

describe("PATCH /claims/{id}", () => {
  const claimed = {
    id: "claim-71e0ab",
    needId: "need-9f3a1c",
    stockId: "stock-2b7d44",
    shelterName: "Hope Shelter",
    collectionPoint: "Community Centre",
    volunteerName: "Alex",
    item: "BLANKETS",
    quantity: 10,
    status: "CLAIMED",
    createdAt: "2026-12-19T10:10:00.000Z",
    updatedAt: "2026-12-19T10:10:00.000Z",
  };

  it("transitions CLAIMED -> PICKED_UP conditionally in a 2-item transaction with activity event", async () => {
    let txCmd;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) return { Item: { ...claimed } };
      assert.ok(command instanceof TransactWriteCommand);
      txCmd = command;
      return {};
    });

    const res = await handler(makeEvent("PATCH", "/claims/claim-71e0ab", { status: "PICKED_UP" }));
    assert.equal(res.statusCode, 200);
    assert.equal(txCmd.input.TransactItems.length, 2);
    const [claimTx, activityTx] = txCmd.input.TransactItems;
    assertAllExpressionTokensUsed(claimTx.Update);
    assert.equal(claimTx.Update.ExpressionAttributeValues[":expectedStatus"], "CLAIMED");
    assert.equal(claimTx.Update.ExpressionAttributeValues[":nextStatus"], "PICKED_UP");
    assert.ok(claimTx.Update.ConditionExpression.includes("#status = :expectedStatus"));
    assert.equal(activityTx.Put.TableName, TABLES.ACTIVITY);
    assert.equal(activityTx.Put.Item.eventType, "CLAIM_PICKED_UP");
    const body = JSON.parse(res.body);
    assert.equal(body.status, "PICKED_UP");
    assert.ok(body.pickedUpAt);
  });

  it("returns 404 or 409 when PICKED_UP conditional check fails", async () => {
    mock.method(docClient, "send", async (command) => {
      if (command instanceof TransactWriteCommand) {
        throw makeTransactionCanceled(["ConditionalCheckFailed", "None"]);
      }
      return { Item: undefined };
    });
    const res404 = await handler(makeEvent("PATCH", "/claims/claim-missing", { status: "PICKED_UP" }));
    assert.equal(res404.statusCode, 404);
    assert.equal(JSON.parse(res404.body).error.code, "CLAIM_NOT_FOUND");

    mock.restoreAll();
    mock.method(docClient, "send", async (command) => {
      if (command instanceof TransactWriteCommand) {
        throw makeTransactionCanceled(["ConditionalCheckFailed", "None"]);
      }
      return { Item: { ...claimed, status: "DELIVERED" } };
    });
    const res409 = await handler(makeEvent("PATCH", "/claims/claim-71e0ab", { status: "PICKED_UP" }));
    assert.equal(res409.statusCode, 409);
    assert.equal(JSON.parse(res409.body).error.code, "INVALID_STATUS_TRANSITION");
  });

  it("transitions PICKED_UP -> DELIVERED in a 3-item transaction using ADD on deliveredQuantity and activity event", async () => {
    let txCmd;
    const pickedUp = { ...claimed, status: "PICKED_UP", pickedUpAt: "2026-12-19T10:20:00.000Z" };
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) return { Item: pickedUp };
      if (command instanceof TransactWriteCommand) {
        txCmd = command;
        return {};
      }
      throw new Error("Unexpected command");
    });

    const res = await handler(makeEvent("PATCH", "/claims/claim-71e0ab", { status: "DELIVERED" }));
    assert.equal(res.statusCode, 200);
    assert.equal(txCmd.input.TransactItems.length, 3);

    const [claimTx, needTx, activityTx] = txCmd.input.TransactItems;
    assert.equal(activityTx.Put.TableName, TABLES.ACTIVITY);
    assert.equal(activityTx.Put.Item.eventType, "CLAIM_DELIVERED");
    assert.equal(claimTx.Update.TableName, TABLES.CLAIMS);
    assertAllExpressionTokensUsed(claimTx.Update);
    assert.equal(claimTx.Update.ExpressionAttributeValues[":expectedStatus"], "PICKED_UP");
    assert.equal(claimTx.Update.ExpressionAttributeValues[":nextStatus"], "DELIVERED");

    assert.equal(needTx.Update.TableName, TABLES.NEEDS);
    assertAllExpressionTokensUsed(needTx.Update);
    assert.equal(needTx.Update.Key.id, "need-9f3a1c");
    assert.ok(needTx.Update.UpdateExpression.includes("ADD #deliveredQuantity :qty"));
    assert.equal(needTx.Update.ExpressionAttributeValues[":qty"], 10);

    const body = JSON.parse(res.body);
    assert.equal(body.status, "DELIVERED");
    assert.ok(body.deliveredAt);
    assert.equal(body.pickedUpAt, pickedUp.pickedUpAt);
  });

  it("prevents delivering a claim from CLAIMED or delivering twice (prevents double-increment)", async () => {
    const db = {
      need: { id: "need-9f3a1c", deliveredQuantity: 0, allocatedQuantity: 10, quantity: 40 },
      claim: { ...claimed, status: "PICKED_UP", pickedUpAt: "2026-12-19T10:20:00.000Z" },
    };

    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) return { Item: { ...db.claim } };
      if (command instanceof TransactWriteCommand) {
        if (db.claim.status !== "PICKED_UP") {
          throw makeTransactionCanceled(["ConditionalCheckFailed", "None"]);
        }
        db.claim.status = "DELIVERED";
        db.need.deliveredQuantity += db.claim.quantity;
        return {};
      }
      throw new Error("Unexpected command");
    });

    const first = await handler(makeEvent("PATCH", "/claims/claim-71e0ab", { status: "DELIVERED" }));
    const second = await handler(makeEvent("PATCH", "/claims/claim-71e0ab", { status: "DELIVERED" }));
    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 409);
    assert.equal(db.need.deliveredQuantity, 10);
  });

  it("maps delivery transaction cancellation when associated need is missing to 404 NEED_NOT_FOUND", async () => {
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        return { Item: { ...claimed, status: "PICKED_UP" } };
      }
      throw makeTransactionCanceled(["None", "ConditionalCheckFailed"]);
    });

    const res = await handler(makeEvent("PATCH", "/claims/claim-71e0ab", { status: "DELIVERED" }));
    assert.equal(res.statusCode, 404);
    assert.equal(JSON.parse(res.body).error.code, "NEED_NOT_FOUND");
  });

  it("rejects unsupported transitions (CLAIMED), unknown status, and disallowed fields with 400", async () => {
    const sendMock = mock.method(docClient, "send", async () => {
      throw new Error("Should not call DynamoDB");
    });

    const badBodies = [
      {},
      { quantity: 5 },
      { status: "UNKNOWN" },
      { status: "CLAIMED" },
    ];
    for (const body of badBodies) {
      const res = await handler(makeEvent("PATCH", "/claims/claim-71e0ab", body));
      assert.equal(res.statusCode, 400);
    }
    assert.equal(sendMock.mock.callCount(), 0);
  });

  it("cancels a CLAIMED claim in a 3-item transaction restoring stock and need quantities", async () => {
    let txCmd;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) return { Item: { ...claimed } };
      if (command instanceof TransactWriteCommand) {
        txCmd = command;
        return {};
      }
      throw new Error("Unexpected command");
    });

    const res = await handler(makeEvent("PATCH", "/claims/claim-71e0ab", { status: "CANCELLED" }));
    assert.equal(res.statusCode, 200);
    assert.equal(txCmd.input.TransactItems.length, 4);

    const [claimTx, stockTx, needTx, activityTx] = txCmd.input.TransactItems;
    assert.equal(activityTx.Put.TableName, TABLES.ACTIVITY);
    assert.equal(activityTx.Put.Item.eventType, "CLAIM_CANCELLED");
    assert.equal(claimTx.Update.TableName, TABLES.CLAIMS);
    assertAllExpressionTokensUsed(claimTx.Update);
    assert.equal(claimTx.Update.ExpressionAttributeValues[":expectedStatus"], "CLAIMED");
    assert.equal(claimTx.Update.ExpressionAttributeValues[":nextStatus"], "CANCELLED");

    assert.equal(stockTx.Update.TableName, TABLES.STOCK);
    assertAllExpressionTokensUsed(stockTx.Update);
    assert.equal(stockTx.Update.Key.id, "stock-2b7d44");
    assert.ok(stockTx.Update.UpdateExpression.includes("#availableQuantity + :qty"));
    assert.ok(stockTx.Update.ConditionExpression.includes("#item = :item"));
    assert.ok(stockTx.Update.ConditionExpression.includes("#availableQuantity >= :zero"));
    assert.equal(stockTx.Update.ExpressionAttributeValues[":zero"], 0);
    assert.equal(stockTx.Update.ExpressionAttributeValues[":qty"], 10);

    assert.equal(needTx.Update.TableName, TABLES.NEEDS);
    assertAllExpressionTokensUsed(needTx.Update);
    assert.equal(needTx.Update.Key.id, "need-9f3a1c");
    assert.ok(needTx.Update.UpdateExpression.includes("#allocatedQuantity - :qty"));
    assert.ok(needTx.Update.UpdateExpression.includes("#remainingQuantity + :qty"));
    assert.ok(needTx.Update.ConditionExpression.includes("#allocatedQuantity >= :qty"));
    assert.ok(needTx.Update.ConditionExpression.includes("#remainingQuantity >= :zero"));
    assert.equal(needTx.Update.ExpressionAttributeValues[":zero"], 0);
    assert.ok(needTx.Update.ConditionExpression.includes("#item = :item"));
    assert.equal(needTx.Update.UpdateExpression.includes("deliveredQuantity"), false);
    assert.equal(needTx.Update.UpdateExpression.includes("isClosed"), false);
    assert.equal(needTx.Update.UpdateExpression.includes("closedAt"), false);
    assert.equal(needTx.Update.UpdateExpression.includes("status"), false);

    const body = JSON.parse(res.body);
    assert.equal(body.status, "CANCELLED");
    assert.ok(body.cancelledAt);
    assert.equal(body.updatedAt, body.cancelledAt);
  });

  it("rejects cancellation for missing claim (404) and non-CLAIMED statuses (409)", async () => {
    mock.method(docClient, "send", async () => ({ Item: undefined }));
    const res404 = await handler(makeEvent("PATCH", "/claims/claim-missing", { status: "CANCELLED" }));
    assert.equal(res404.statusCode, 404);
    assert.equal(JSON.parse(res404.body).error.code, "CLAIM_NOT_FOUND");

    for (const status of ["PICKED_UP", "DELIVERED", "CANCELLED"]) {
      mock.restoreAll();
      mock.method(docClient, "send", async (command) => {
        assert.ok(command instanceof GetCommand);
        return { Item: { ...claimed, status } };
      });
      const res409 = await handler(makeEvent("PATCH", "/claims/claim-71e0ab", { status: "CANCELLED" }));
      assert.equal(res409.statusCode, 409, `Status ${status} should reject cancellation with 409`);
      assert.equal(JSON.parse(res409.body).error.code, "INVALID_STATUS_TRANSITION");
    }
  });

  it("prevents duplicate restoration and blocks pickup/delivery after cancellation", async () => {
    const db = {
      need: {
        id: "need-9f3a1c",
        item: "BLANKETS",
        quantity: 40,
        allocatedQuantity: 10,
        remainingQuantity: 30,
        deliveredQuantity: 0,
      },
      stock: {
        id: "stock-2b7d44",
        item: "BLANKETS",
        quantity: 30,
        availableQuantity: 20,
      },
      claim: { ...claimed },
    };

    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) return { Item: { ...db.claim } };
      if (command instanceof TransactWriteCommand) {
        const [first] = command.input.TransactItems;
        const nextStatus = first.Update.ExpressionAttributeValues[":nextStatus"];
        if (nextStatus === "CANCELLED") {
          if (db.claim.status !== "CLAIMED") {
            throw makeTransactionCanceled(["ConditionalCheckFailed", "None", "None", "None"]);
          }
          db.claim.status = "CANCELLED";
          db.stock.availableQuantity += db.claim.quantity;
          db.need.allocatedQuantity -= db.claim.quantity;
          db.need.remainingQuantity += db.claim.quantity;
          return {};
        }
        throw makeTransactionCanceled(["ConditionalCheckFailed", "None"]);
      }
      throw new Error("Unexpected command");
    });

    const first = await handler(makeEvent("PATCH", "/claims/claim-71e0ab", { status: "CANCELLED" }));
    const second = await handler(makeEvent("PATCH", "/claims/claim-71e0ab", { status: "CANCELLED" }));
    const pickupAfter = await handler(makeEvent("PATCH", "/claims/claim-71e0ab", { status: "PICKED_UP" }));
    const deliverAfter = await handler(makeEvent("PATCH", "/claims/claim-71e0ab", { status: "DELIVERED" }));

    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 409);
    assert.equal(pickupAfter.statusCode, 409);
    assert.equal(deliverAfter.statusCode, 409);

    assert.equal(db.claim.status, "CANCELLED");
    assert.equal(db.stock.availableQuantity, 30);
    assert.equal(db.need.allocatedQuantity, 0);
    assert.equal(db.need.remainingQuantity, 40);
    assert.equal(db.need.deliveredQuantity, 0);
  });

  it("maps cancellation transaction failure reasons to specific 409 error codes", async () => {
    const cases = [
      { codes: ["None", "ConditionalCheckFailed", "None"], code: "STOCK_CONFLICT" },
      { codes: ["None", "None", "ConditionalCheckFailed"], code: "NEED_CONFLICT" },
      { codes: ["TransactionConflict", "None", "None"], code: "CONFLICT" },
    ];

    for (const c of cases) {
      mock.restoreAll();
      mock.method(docClient, "send", async (command) => {
        if (command instanceof GetCommand) return { Item: { ...claimed } };
        throw makeTransactionCanceled(c.codes);
      });
      const res = await handler(makeEvent("PATCH", "/claims/claim-71e0ab", { status: "CANCELLED" }));
      assert.equal(res.statusCode, 409);
      assert.equal(JSON.parse(res.body).error.code, c.code);
    }
  });
});
