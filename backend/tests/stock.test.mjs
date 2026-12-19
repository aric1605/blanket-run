import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import {
  GetCommand,
  PutCommand,
  ScanCommand,
  UpdateCommand,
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

function makeConditionalError() {
  const err = new Error("The conditional request failed");
  err.name = "ConditionalCheckFailedException";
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
  it("creates stock with availableQuantity initialized to quantity and returns 201", async () => {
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
    assert.ok(savedCommand instanceof PutCommand);
    assert.equal(savedCommand.input.TableName, TABLES.STOCK);
    assert.equal(savedCommand.input.ConditionExpression, "attribute_not_exists(#id)");
    assertAllExpressionTokensUsed(savedCommand.input);

    const stored = savedCommand.input.Item;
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
      throw makeConditionalError();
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
    availableQuantity: 20, // 10 already reserved
    createdAt: "2026-12-19T10:05:00.000Z",
    updatedAt: "2026-12-19T10:10:00.000Z",
  };

  it("increases quantity and availableQuantity by delta while preserving reserved stock", async () => {
    let updateCmd;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        return { Item: { ...baseStock } };
      }
      updateCmd = command;
      return {
        Attributes: {
          ...baseStock,
          quantity: 40,
          availableQuantity: 30,
          updatedAt: command.input.ExpressionAttributeValues[":updatedAt"],
        },
      };
    });

    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 40 }));
    assert.equal(res.statusCode, 200);
    assertAllExpressionTokensUsed(updateCmd.input);
    assert.equal(updateCmd.input.ExpressionAttributeValues[":expectedQuantity"], 30);
    assert.equal(updateCmd.input.ExpressionAttributeValues[":newQuantity"], 40);
    assert.equal(updateCmd.input.ExpressionAttributeValues[":delta"], 10);
    assert.equal(updateCmd.input.ExpressionAttributeValues[":zero"], 0);
    assert.ok(updateCmd.input.ConditionExpression.includes("#availableQuantity >= :zero"));

    const body = JSON.parse(res.body);
    assert.equal(body.quantity, 40);
    assert.equal(body.availableQuantity, 30); // reserved remains 10
  });

  it("decreases quantity safely down to reserved stock so availableQuantity hits 0 without going negative", async () => {
    let updateCmd;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        return { Item: { ...baseStock } };
      }
      updateCmd = command;
      return {
        Attributes: {
          ...baseStock,
          quantity: 10,
          availableQuantity: 0,
        },
      };
    });

    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 10 }));
    assert.equal(res.statusCode, 200);
    assertAllExpressionTokensUsed(updateCmd.input);
    assert.equal(updateCmd.input.ExpressionAttributeValues[":decrease"], 20);
    assert.ok(updateCmd.input.ConditionExpression.includes("#availableQuantity >= :decrease"));

    const body = JSON.parse(res.body);
    assert.equal(body.quantity, 10);
    assert.equal(body.availableQuantity, 0);
  });

  it("handles no-op quantity update without modifying availableQuantity or leaving unused tokens", async () => {
    let updateCmd;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        return { Item: { ...baseStock } };
      }
      updateCmd = command;
      return { Attributes: { ...baseStock } };
    });

    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 30 }));
    assert.equal(res.statusCode, 200);
    assertAllExpressionTokensUsed(updateCmd.input);
    assert.equal(updateCmd.input.UpdateExpression.includes("#availableQuantity"), false);
  });

  it("rejects reduction below reserved stock with 409 without sending UpdateCommand", async () => {
    const calls = [];
    mock.method(docClient, "send", async (command) => {
      calls.push(command);
      return { Item: { ...baseStock } }; // reserved = 10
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

  it("classifies ConditionalCheckFailedException after concurrent claim as 409 INVALID_QUANTITY_REDUCTION", async () => {
    let getCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        getCount += 1;
        if (getCount === 2) {
          assert.equal(command.input.ConsistentRead, true);
        }
        return getCount === 1
          ? { Item: { ...baseStock } } // allocated/delivered: 10
          : { Item: { ...baseStock, availableQuantity: 10 } }; // allocated/delivered: 20 after concurrent claim
      }
      throw makeConditionalError();
    });

    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 15 }));
    assert.equal(res.statusCode, 409);
    assert.equal(JSON.parse(res.body).error.code, "INVALID_QUANTITY_REDUCTION");
  });

  it("preserves restored stock when a concurrent claim cancellation occurs during an inventory decrease", async () => {
    const db = { stock: { ...baseStock } }; // quantity=30, availableQuantity=20 (10 allocated/delivered)
    let simulatedCancelDone = false;

    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        return { Item: { ...db.stock } };
      }
      if (command instanceof UpdateCommand) {
        // Simulate a concurrent claim cancellation restoring 10 units right before Update executes.
        if (!simulatedCancelDone) {
          simulatedCancelDone = true;
          db.stock.availableQuantity += 10; // now 30 available, 0 allocated/delivered
        }
        const expected = command.input.ExpressionAttributeValues[":expectedQuantity"];
        const decrease = command.input.ExpressionAttributeValues[":decrease"];
        if (db.stock.quantity !== expected || db.stock.availableQuantity < decrease) {
          throw makeConditionalError();
        }
        db.stock.quantity = command.input.ExpressionAttributeValues[":newQuantity"];
        db.stock.availableQuantity -= decrease;
        return { Attributes: { ...db.stock } };
      }
      throw new Error("Unexpected command");
    });

    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 15 }));
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.quantity, 15);
    assert.equal(body.availableQuantity, 15); // restored 10 units preserved, never exceeds quantity
  });

  it("classifies ConditionalCheckFailedException after concurrent quantity edit as 409 CONFLICT", async () => {
    let getCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        getCount += 1;
        return getCount === 1
          ? { Item: { ...baseStock, quantity: 30, availableQuantity: 20 } }
          : { Item: { ...baseStock, quantity: 50, availableQuantity: 40 } };
      }
      throw makeConditionalError();
    });

    const res = await handler(makeEvent("PATCH", "/stock/stock-2b7d44", { quantity: 40 }));
    assert.equal(res.statusCode, 409);
    assert.equal(JSON.parse(res.body).error.code, "CONFLICT");
  });

  it("classifies ConditionalCheckFailedException after concurrent delete as 404 STOCK_NOT_FOUND", async () => {
    let getCount = 0;
    mock.method(docClient, "send", async (command) => {
      if (command instanceof GetCommand) {
        getCount += 1;
        return getCount === 1 ? { Item: { ...baseStock } } : { Item: undefined };
      }
      throw makeConditionalError();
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
