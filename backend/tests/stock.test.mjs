import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import {
  GetCommand,
  ScanCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { TABLES, docClient } from "../db.mjs";
import { handler } from "../index.mjs";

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

describe("GET /stock", () => {
  it("scans all pages and returns { stock: [...] } sorted by availableQuantity descending", async () => {
    const pages = [
      {
        Items: [
          {
            id: "stock-low",
            collectionPoint: "South Hub",
            item: "BLANKETS",
            quantity: 20,
            availableQuantity: 5,
            createdAt: "2026-12-19T12:00:00.000Z",
            updatedAt: "2026-12-19T12:00:00.000Z",
          },
          {
            id: "stock-tie-old",
            collectionPoint: "Old Hub",
            item: "JACKETS",
            quantity: 20,
            availableQuantity: 20,
            createdAt: "2026-12-19T09:00:00.000Z",
            updatedAt: "2026-12-19T09:00:00.000Z",
          },
        ],
        LastEvaluatedKey: { id: "stock-tie-old" },
      },
      {
        Items: [
          {
            id: "stock-high",
            collectionPoint: "Community Centre",
            item: "BLANKETS",
            quantity: 30,
            availableQuantity: 30,
            createdAt: "2026-12-19T10:05:00.000Z",
            updatedAt: "2026-12-19T10:05:00.000Z",
          },
          {
            id: "stock-tie-new",
            collectionPoint: "North Relief Hub",
            item: "BLANKETS",
            quantity: 20,
            availableQuantity: 20,
            createdAt: "2026-12-19T11:00:00.000Z",
            updatedAt: "2026-12-19T11:00:00.000Z",
          },
        ],
      },
    ];

    let callIndex = 0;
    mock.method(docClient, "send", async (command) => {
      assert.ok(command instanceof ScanCommand);
      assert.equal(command.input.TableName, TABLES.STOCK);
      if (callIndex === 1) {
        assert.deepEqual(command.input.ExclusiveStartKey, { id: "stock-tie-old" });
      }
      return pages[callIndex++];
    });

    const res = await handler(makeEvent("GET", "/stock"));
    assert.equal(res.statusCode, 200);
    assert.equal(callIndex, 2);
    const body = JSON.parse(res.body);
    assert.ok(Array.isArray(body.stock));
    assert.deepEqual(
      body.stock.map((s) => s.id),
      ["stock-high", "stock-tie-new", "stock-tie-old", "stock-low"]
    );
  });

  it("returns { stock: [] } when there are no stock items", async () => {
    mock.method(docClient, "send", async () => ({ Items: [] }));
    const res = await handler(makeEvent("GET", "/stock"));
    assert.equal(res.statusCode, 200);
    assert.deepEqual(JSON.parse(res.body), { stock: [] });
  });
});

describe("POST /stock", () => {
  it("creates stock and STOCK_ADDED activity event atomically and returns 201", async () => {
    let savedCommand;
    mock.method(docClient, "send", async (command) => {
      savedCommand = command;
      return {};
    });

    const res = await handler(
      makeEvent("POST", "/stock", {
        collectionPoint: "  Community Centre  ",
        item: "BLANKETS",
        quantity: 30,
      })
    );

    assert.equal(res.statusCode, 201);
    assert.ok(savedCommand instanceof TransactWriteCommand);
    assert.equal(savedCommand.input.TransactItems.length, 2);

    const [stockTx, activityTx] = savedCommand.input.TransactItems;
    assert.equal(stockTx.Put.TableName, TABLES.STOCK);
    assert.equal(stockTx.Put.ConditionExpression, "attribute_not_exists(#id)");
    assertAllExpressionTokensUsed(stockTx.Put);

    assert.equal(activityTx.Put.TableName, TABLES.ACTIVITY);
    assert.equal(activityTx.Put.Item.eventType, "STOCK_ADDED");
    assert.equal(activityTx.Put.Item.entityType, "STOCK");
    assert.equal(activityTx.Put.Item.entityId, stockTx.Put.Item.id);
    assert.match(activityTx.Put.Item.id, /^act-[0-9a-f-]{36}$/);

    const stored = stockTx.Put.Item;
    assert.match(stored.id, /^stock-[0-9a-f]{8}$/);
    assert.equal(stored.collectionPoint, "Community Centre");
    assert.equal(stored.item, "BLANKETS");
    assert.equal(stored.quantity, 30);
    assert.equal(stored.availableQuantity, 30);
    assert.ok(!Number.isNaN(Date.parse(stored.createdAt)));
    assert.equal(stored.createdAt, stored.updatedAt);
    assert.deepEqual(JSON.parse(res.body), stored);
  });

  it("rejects invalid inputs with HTTP 400 and does not write to DynamoDB", async () => {
    const sendMock = mock.method(docClient, "send", async () => {
      throw new Error("Should not call DynamoDB");
    });

    const invalidBodies = [
      undefined,
      "{bad json",
      { collectionPoint: "   ", item: "BLANKETS", quantity: 30 },
      { collectionPoint: "Centre", item: "blankets", quantity: 30 },
      { collectionPoint: "Centre", item: "WATER", quantity: 30 },
      { collectionPoint: "Centre", item: "BLANKETS", quantity: 0 },
      { collectionPoint: "Centre", item: "BLANKETS", quantity: -10 },
      { collectionPoint: "Centre", item: "BLANKETS", quantity: 10.5 },
      { collectionPoint: "Centre", item: "BLANKETS", quantity: "30" },
      { collectionPoint: "Centre", item: "BLANKETS", quantity: 10001 },
    ];

    for (const body of invalidBodies) {
      const res = await handler(makeEvent("POST", "/stock", body));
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
      makeEvent("POST", "/stock", {
        collectionPoint: "Community Centre",
        item: "BLANKETS",
        quantity: 30,
      })
    );
    assert.equal(res.statusCode, 409);
    assert.equal(JSON.parse(res.body).error.code, "DUPLICATE_ID");
  });
});

describe("PATCH /stock/{id}", () => {
  const baseStock = {
    id: "stock-2b7d44",
    collectionPoint: "Community Centre",
    item: "BLANKETS",
    quantity: 30,
    availableQuantity: 20, // 10 allocated/delivered
    createdAt: "2026-12-19T10:05:00.000Z",
    updatedAt: "2026-12-19T10:10:00.000Z",
  };

  it("increases quantity and emits STOCK_UPDATED atomically via TransactWriteCommand", async () => {
    let txCmd;
    let getCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        getCount += 1;
        return getCount === 1
          ? { Item: { ...baseStock } }
          : { Item: { ...baseStock, quantity: 40, availableQuantity: 30 } };
      }
      assert.ok(command instanceof TransactWriteCommand);
      txCmd = command;
      return {};
    });

    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 40 }));
    assert.equal(res.statusCode, 200);
    assert.equal(txCmd.input.TransactItems.length, 2);

    const [stockTx, activityTx] = txCmd.input.TransactItems;
    assertAllExpressionTokensUsed(stockTx.Update);
    assert.equal(stockTx.Update.ExpressionAttributeValues[":expectedQuantity"], 30);
    assert.equal(stockTx.Update.ExpressionAttributeValues[":newQuantity"], 40);
    assert.equal(stockTx.Update.ExpressionAttributeValues[":delta"], 10);
    assert.equal(stockTx.Update.ExpressionAttributeValues[":zero"], 0);
    assert.ok(stockTx.Update.ConditionExpression.includes("#availableQuantity >= :zero"));

    assert.equal(activityTx.Put.TableName, TABLES.ACTIVITY);
    assert.equal(activityTx.Put.Item.eventType, "STOCK_UPDATED");

    const body = JSON.parse(res.body);
    assert.equal(body.quantity, 40);
    assert.equal(body.availableQuantity, 30);
  });

  it("decreases quantity safely down to allocated/delivered stock so availableQuantity hits 0", async () => {
    let txCmd;
    let getCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        getCount += 1;
        return getCount === 1
          ? { Item: { ...baseStock } }
          : { Item: { ...baseStock, quantity: 10, availableQuantity: 0 } };
      }
      txCmd = command;
      return {};
    });

    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 10 }));
    assert.equal(res.statusCode, 200);
    const [stockTx] = txCmd.input.TransactItems;
    assertAllExpressionTokensUsed(stockTx.Update);
    assert.equal(stockTx.Update.ExpressionAttributeValues[":decrease"], 20);
    assert.ok(stockTx.Update.ConditionExpression.includes("#availableQuantity >= :decrease"));

    const body = JSON.parse(res.body);
    assert.equal(body.quantity, 10);
    assert.equal(body.availableQuantity, 0);
  });

  it("skips transaction and emits NO STOCK_UPDATED event for genuine no-op updates", async () => {
    let txCalled = false;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof TransactWriteCommand) {
        txCalled = true;
        throw new Error("Should not write on no-op");
      }
      return { Item: { ...baseStock } };
    });

    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 30 }));
    assert.equal(res.statusCode, 200);
    assert.equal(txCalled, false);
  });

  it("rejects reduction below allocated/delivered stock with 409 without sending transaction", async () => {
    const calls = [];
    mock.method(docClient, "send", async (command) => {
      calls.push(command);
      return { Item: { ...baseStock } };
    });

    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 9 }));
    assert.equal(res.statusCode, 409);
    assert.equal(JSON.parse(res.body).error.code, "INVALID_QUANTITY_REDUCTION");
    assert.equal(calls.length, 1);
    assert.ok(calls[0] instanceof GetCommand);
  });

  it("returns 404 STOCK_NOT_FOUND when stock item does not exist", async () => {
    mock.method(docClient, "send", async () => ({ Item: undefined }));
    const res = await handler(makeEvent("PATCH", "/stock/stock-missing", { quantity: 40 }));
    assert.equal(res.statusCode, 404);
    assert.equal(JSON.parse(res.body).error.code, "STOCK_NOT_FOUND");
  });

  it("rejects editing stock whose availableQuantity violates bounds", async () => {
    for (const badAvailable of [-1, 31]) {
      mock.restoreAll();
      mock.method(docClient, "send", async () => ({
        Item: { ...baseStock, availableQuantity: badAvailable },
      }));
      const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 40 }));
      assert.equal(res.statusCode, 409);
      assert.equal(JSON.parse(res.body).error.code, "INVALID_QUANTITY_INVARIANT");
    }
  });

  it("classifies TransactionCanceledException after concurrent claim as 409 INVALID_QUANTITY_REDUCTION", async () => {
    let getCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        getCount += 1;
        if (getCount === 2) {
          assert.equal(command.input.ConsistentRead, true);
        }
        return getCount === 1
          ? { Item: { ...baseStock } }
          : { Item: { ...baseStock, availableQuantity: 10 } };
      }
      throw makeTransactionCanceled(["ConditionalCheckFailed", "None"]);
    });

    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 15 }));
    assert.equal(res.statusCode, 409);
    assert.equal(JSON.parse(res.body).error.code, "INVALID_QUANTITY_REDUCTION");
  });

  it("preserves restored stock when a concurrent claim cancellation occurs during an inventory decrease", async () => {
    const db = { stock: { ...baseStock } };
    let simulatedCancelDone = false;

    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        return { Item: { ...db.stock } };
      }
      if (command instanceof TransactWriteCommand) {
        if (!simulatedCancelDone) {
          simulatedCancelDone = true;
          db.stock.availableQuantity += 10;
        }
        const [stockTx] = command.input.TransactItems;
        const expected = stockTx.Update.ExpressionAttributeValues[":expectedQuantity"];
        const decrease = stockTx.Update.ExpressionAttributeValues[":decrease"];
        if (db.stock.quantity !== expected || db.stock.availableQuantity < decrease) {
          throw makeTransactionCanceled(["ConditionalCheckFailed", "None"]);
        }
        db.stock.quantity = stockTx.Update.ExpressionAttributeValues[":newQuantity"];
        db.stock.availableQuantity -= decrease;
        return {};
      }
      throw new Error("Unexpected command");
    });

    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 15 }));
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.quantity, 15);
    assert.equal(body.availableQuantity, 15);
  });

  it("classifies TransactionCanceledException after concurrent quantity edit as 409 CONFLICT", async () => {
    let getCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        getCount += 1;
        return getCount === 1
          ? { Item: { ...baseStock, quantity: 30, availableQuantity: 20 } }
          : { Item: { ...baseStock, quantity: 50, availableQuantity: 40 } };
      }
      throw makeTransactionCanceled(["ConditionalCheckFailed", "None"]);
    });

    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 40 }));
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
      return { Item: { ...baseStock } };
    });

    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 40 }));
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.quantity, 40);
    assert.equal(body.isEstimated, true);
    assert.equal(body.refreshRecommended, true);
    assert.equal(warnSpy.mock.callCount(), 1);
  });

  it("classifies activity Put failure as 409 ACTIVITY_CONFLICT", async () => {
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) return { Item: { ...baseStock } };
      throw makeTransactionCanceled(["None", "ConditionalCheckFailed"]);
    });
    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 40 }));
    assert.equal(res.statusCode, 409);
    assert.equal(JSON.parse(res.body).error.code, "ACTIVITY_CONFLICT");
  });

  it("classifies TransactionCanceledException after concurrent delete as 404 STOCK_NOT_FOUND", async () => {
    let getCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        getCount += 1;
        return getCount === 1 ? { Item: { ...baseStock } } : { Item: undefined };
      }
      throw makeTransactionCanceled(["ConditionalCheckFailed", "None"]);
    });

    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 40 }));
    assert.equal(res.statusCode, 404);
    assert.equal(JSON.parse(res.body).error.code, "STOCK_NOT_FOUND");
  });

  it("rejects empty body, disallowed fields, invalid quantity, and whitespace id with 400", async () => {
    const sendMock = mock.method(docClient, "send", async () => {
      throw new Error("Should not call DynamoDB");
    });

    const badCases = [
      ["/stock/stock-1", {}],
      ["/stock/stock-1", { availableQuantity: 5 }],
      ["/stock/stock-1", { collectionPoint: "Other Hub" }],
      ["/stock/stock-1", { item: "JACKETS" }],
      ["/stock/stock-1", { quantity: 0 }],
      ["/stock/stock-1", { quantity: -1 }],
      ["/stock/stock-1", { quantity: "40" }],
      ["/stock/bad%20id", { quantity: 40 }],
    ];

    for (const [path, body] of badCases) {
      const res = await handler(makeEvent("PATCH", path, body));
      assert.equal(res.statusCode, 400, `${path} ${JSON.stringify(body)} should return 400`);
    }
    assert.equal(sendMock.mock.callCount(), 0);
  });
});
