import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { TABLES, docClient } from "../db.mjs";
import { handler } from "../index.mjs";
import {
  ACTIVITY_EVENT_TYPES,
  ACTIVITY_SCOPE_GLOBAL,
  DEFAULT_ACTIVITY_LIMIT,
  MAX_ACTIVITY_LIMIT,
  MAX_ACTIVITY_QUERY_PAGES,
  buildActivityEvent,
  decodeActivityCursor,
  encodeActivityCursor,
  formatPublicActivityEvent,
  parseActivityLimit,
} from "../utils/activity.mjs";

function makeEvent(method, rawPath, queryStringParameters) {
  return {
    version: "2.0",
    rawPath,
    ...(queryStringParameters ? { queryStringParameters } : {}),
    requestContext: {
      http: { method, path: rawPath },
    },
  };
}

function makeActivityRecord(index, eventType = "CLAIM_CREATED", entityType = "CLAIM", entityId = "claim-1") {
  const createdAt = `2026-12-19T12:00:${String(59 - index).padStart(2, "0")}.000Z`;
  const id = `act-00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  return {
    scope: ACTIVITY_SCOPE_GLOBAL,
    sortKey: `${createdAt}#${id}`,
    id,
    eventType,
    entityType,
    entityId,
    createdAt,
    visibility: "PUBLIC_MVP",
    metadata: { item: "BLANKETS", quantity: 10, reportedActorName: "Alex" },
  };
}

afterEach(() => {
  mock.restoreAll();
});

describe("activity utilities", () => {
  it("builds UUID-backed events with sanitized metadata and strips internal keys on output", () => {
    const event = buildActivityEvent({
      eventType: "CLAIM_CREATED",
      entityType: "CLAIM",
      entityId: "claim-1",
      createdAt: "2026-12-19T12:00:00.000Z",
      metadata: {
        item: "BLANKETS",
        quantity: 10,
        reportedActorName: "Alex",
        secretToken: "must-be-dropped",
      },
    });

    assert.equal(event.scope, "GLOBAL");
    assert.match(event.id, /^act-[0-9a-f-]{36}$/);
    assert.equal(event.sortKey, `2026-12-19T12:00:00.000Z#${event.id}`);
    assert.equal("secretToken" in event.metadata, false);

    const publicEvent = formatPublicActivityEvent(event);
    assert.equal("scope" in publicEvent, false);
    assert.equal("sortKey" in publicEvent, false);
    assert.equal(publicEvent.id, event.id);
    assert.equal(publicEvent.eventType, "CLAIM_CREATED");
    assert.equal(ACTIVITY_EVENT_TYPES.length, 9);
  });

  it("validates limits and rejects malicious or malformed cursors", () => {
    assert.deepEqual(parseActivityLimit(undefined), { ok: true, value: DEFAULT_ACTIVITY_LIMIT });
    assert.deepEqual(parseActivityLimit("1"), { ok: true, value: 1 });
    assert.deepEqual(parseActivityLimit(String(MAX_ACTIVITY_LIMIT)), { ok: true, value: MAX_ACTIVITY_LIMIT });
    assert.equal(parseActivityLimit("0").ok, false);
    assert.equal(parseActivityLimit("101").ok, false);
    assert.equal(parseActivityLimit("abc").ok, false);

    const validKey = { scope: "GLOBAL", sortKey: "2026-12-19T12:00:00.000Z#act-uuid-1" };
    const cursor = encodeActivityCursor(validKey);
    assert.deepEqual(decodeActivityCursor(cursor), { ok: true, value: validKey });

    // Reject cursor attempting to override scope or inject extra keys
    const forgedScope = Buffer.from(
      JSON.stringify({ scope: "OTHER_PARTITION", sortKey: validKey.sortKey }),
      "utf8"
    ).toString("base64url");
    assert.equal(decodeActivityCursor(forgedScope).ok, false);
    assert.equal(decodeActivityCursor("not-valid-base64!!!").ok, false);
    assert.equal(decodeActivityCursor(Buffer.from("{}", "utf8").toString("base64url")).ok, false);
    assert.equal(
      decodeActivityCursor(Buffer.from(JSON.stringify({ sortKey: "bad" }), "utf8").toString("base64url")).ok,
      false
    );
  });
});

describe("GET /activity", () => {
  it("queries newest-first without exposing scope/sortKey and encodes nextCursor", async () => {
    const rec1 = makeActivityRecord(1);
    const rec2 = makeActivityRecord(2);
    let captured;

    mock.method(docClient, "send", async (command) => {
      assert.ok(command instanceof QueryCommand);
      captured = command.input;
      return {
        Items: [rec1, rec2],
        LastEvaluatedKey: { scope: "GLOBAL", sortKey: rec2.sortKey },
      };
    });

    const res = await handler(makeEvent("GET", "/activity", { limit: "2" }));
    assert.equal(res.statusCode, 200);
    assert.equal(captured.TableName, TABLES.ACTIVITY);
    assert.equal(captured.ScanIndexForward, false);
    assert.equal(captured.Limit, 2);

    const body = JSON.parse(res.body);
    assert.equal(body.events.length, 2);
    assert.equal("scope" in body.events[0], false);
    assert.equal("sortKey" in body.events[0], false);
    assert.ok(body.nextCursor);
    assert.deepEqual(decodeActivityCursor(body.nextCursor).value, {
      scope: "GLOBAL",
      sortKey: rec2.sortKey,
    });
  });

  it("continues querying across empty filtered pages and resumes after last returned item when over-fetched", async () => {
    const match1 = makeActivityRecord(1, "NEED_CLOSED", "NEED", "need-1");
    const match2 = makeActivityRecord(2, "NEED_CLOSED", "NEED", "need-2");
    const match3 = makeActivityRecord(3, "NEED_CLOSED", "NEED", "need-3");
    let queryCount = 0;

    mock.method(docClient, "send", async (command) => {
      assert.ok(command instanceof QueryCommand);
      assert.equal(command.input.FilterExpression, "#eventType = :eventType");
      queryCount += 1;
      if (queryCount === 1) {
        // Empty filtered page that still has LastEvaluatedKey must NOT end pagination!
        return {
          Items: [],
          LastEvaluatedKey: { scope: "GLOBAL", sortKey: "2026-12-19T12:00:50.000Z#act-skip" },
        };
      }
      return {
        Items: [match1, match2, match3],
        LastEvaluatedKey: { scope: "GLOBAL", sortKey: match3.sortKey },
      };
    });

    const res = await handler(
      makeEvent("GET", "/activity", { eventType: "NEED_CLOSED", limit: "2" })
    );
    assert.equal(res.statusCode, 200);
    assert.equal(queryCount, 2);
    const body = JSON.parse(res.body);
    assert.deepEqual(body.events.map((e) => e.id), [match1.id, match2.id]);
    assert.deepEqual(decodeActivityCursor(body.nextCursor).value, {
      scope: "GLOBAL",
      sortKey: match2.sortKey,
    });
  });

  it("sanitizes metadata values (strips control chars, caps length, drops non-primitives)", () => {
    const event = buildActivityEvent({
      eventType: "CLAIM_CREATED",
      entityType: "CLAIM",
      entityId: "claim-1",
      metadata: {
        reportedActorName: `  Alex\u0000\u0007${"x".repeat(120)}  `,
        needId: `need-${"a".repeat(140)}`,
        quantity: Number.POSITIVE_INFINITY,
        delta: -5,
        shelterName: { nested: "bad" },
        item: "BLANKETS",
      },
    });
    assert.equal(event.metadata.reportedActorName.length, 100);
    assert.equal(event.metadata.reportedActorName.includes("\u0000"), false);
    assert.equal(event.metadata.needId.length, 128);
    assert.equal("quantity" in event.metadata, false);
    assert.equal(event.metadata.delta, -5);
    assert.equal("shelterName" in event.metadata, false);
    assert.equal(event.metadata.item, "BLANKETS");
  });

  it("bounds filtered pagination to MAX_ACTIVITY_QUERY_PAGES and returns a continuation cursor", async () => {
    let queryCount = 0;
    mock.method(docClient, "send", async () => {
      queryCount += 1;
      const sortKey = `2026-12-19T12:00:${String(59 - queryCount).padStart(2, "0")}.000Z#act-page-${queryCount}`;
      return {
        Items: [],
        LastEvaluatedKey: { scope: "GLOBAL", sortKey },
      };
    });

    const res = await handler(
      makeEvent("GET", "/activity", { eventType: "NEED_CLOSED", limit: "5" })
    );
    assert.equal(res.statusCode, 200);
    assert.equal(queryCount, MAX_ACTIVITY_QUERY_PAGES);
    const body = JSON.parse(res.body);
    assert.deepEqual(body.events, []);
    assert.ok(body.nextCursor, "Must return a continuation cursor when LastEvaluatedKey remains");
    assert.equal(decodeActivityCursor(body.nextCursor).ok, true);
  });

  it("rejects invalid limit, eventType, entityType, entityId, and cursor with 400", async () => {
    const badQueries = [
      { limit: "101" },
      { eventType: "UNKNOWN_EVENT" },
      { entityType: "USER" },
      { entityId: "bad id" },
      { cursor: "invalid!!!" },
    ];
    for (const q of badQueries) {
      const res = await handler(makeEvent("GET", "/activity", q));
      assert.equal(res.statusCode, 400, `${JSON.stringify(q)} should return 400`);
    }
  });
});
