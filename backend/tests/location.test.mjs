import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { docClient } from "../db.mjs";
import { handler } from "../index.mjs";
import {
  hasValidCoordinates,
  haversineDistanceKm,
  locationsEqual,
  validateLocation,
} from "../utils/location.mjs";

function makeEvent(method, rawPath, body) {
  return {
    version: "2.0",
    rawPath,
    requestContext: { http: { method, path: rawPath } },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
}

afterEach(() => {
  mock.restoreAll();
});

describe("location utils (Phase 11)", () => {
  it("validates full, partial, undefined, and null locations", () => {
    assert.deepEqual(validateLocation(undefined), { ok: true, value: undefined });
    assert.deepEqual(validateLocation(null), { ok: true, value: null });

    const full = validateLocation({
      address: "  12 Relief Rd\n",
      city: "Delhi",
      postalCode: "110001",
      latitude: 28.6139391,
      longitude: 77.2090212,
    });
    assert.equal(full.ok, true);
    assert.deepEqual(full.value, {
      address: "12 Relief Rd",
      city: "Delhi",
      postalCode: "110001",
      latitude: 28.613939,
      longitude: 77.209021,
    });

    const cityOnly = validateLocation({ city: "Mumbai" });
    assert.equal(cityOnly.ok, true);
    assert.deepEqual(cityOnly.value, { city: "Mumbai" });
  });

  it("rejects empty, unknown, incomplete, non-numeric, out-of-range, and overlong locations", () => {
    assert.equal(validateLocation({}).error.code, "EMPTY_LOCATION");
    assert.equal(validateLocation({ city: "   " }).error.code, "EMPTY_LOCATION");
    assert.equal(validateLocation("Delhi").error.code, "INVALID_LOCATION");
    assert.equal(validateLocation([]).error.code, "INVALID_LOCATION");
    assert.equal(validateLocation({ country: "India" }).error.code, "INVALID_LOCATION_FIELD");
    assert.equal(validateLocation({ latitude: 28.6 }).error.code, "INCOMPLETE_COORDINATES");
    assert.equal(validateLocation({ longitude: 77.2 }).error.code, "INCOMPLETE_COORDINATES");
    assert.equal(
      validateLocation({ latitude: "28.6", longitude: 77.2 }).error.code,
      "INVALID_COORDINATES"
    );
    assert.equal(
      validateLocation({ latitude: 95, longitude: 77.2 }).error.code,
      "INVALID_COORDINATES"
    );
    assert.equal(
      validateLocation({ latitude: 28.6, longitude: 190 }).error.code,
      "INVALID_COORDINATES"
    );
    assert.equal(
      validateLocation({ address: "a".repeat(161) }).error.code,
      "INVALID_LOCATION"
    );
    assert.equal(
      validateLocation({ city: "c".repeat(81) }).error.code,
      "INVALID_LOCATION"
    );
    assert.equal(
      validateLocation({ postalCode: "1".repeat(21) }).error.code,
      "INVALID_LOCATION"
    );
  });

  it("compares locations accurately with locationsEqual", () => {
    assert.equal(locationsEqual(undefined, null), true);
    assert.equal(locationsEqual({ city: "Delhi" }, { city: "Delhi" }), true);
    assert.equal(locationsEqual({ city: "Delhi" }, { city: "Mumbai" }), false);
    assert.equal(locationsEqual({ city: "Delhi" }, null), false);
    assert.equal(
      locationsEqual({ city: "Delhi", latitude: 28.6, longitude: 77.2 }, { city: "Delhi" }),
      false
    );
  });

  it("checks coordinate validity and computes straight-line Haversine distance", () => {
    assert.equal(hasValidCoordinates({ latitude: 28.6, longitude: 77.2 }), true);
    assert.equal(hasValidCoordinates({ latitude: 28.6 }), false);
    assert.equal(hasValidCoordinates(null), false);

    // Connaught Place (Delhi) to India Gate (~2.3 km straight-line)
    const dist = haversineDistanceKm(
      { latitude: 28.6315, longitude: 77.2167 },
      { latitude: 28.6129, longitude: 77.2295 }
    );
    assert.ok(dist > 2.0 && dist < 2.8, `Expected ~2.4 km, got ${dist}`);
    assert.equal(haversineDistanceKm({ city: "Delhi" }, { latitude: 28.6, longitude: 77.2 }), null);
    assert.equal(haversineDistanceKm({ latitude: 28.6, longitude: 77.2 }, null), null);
  });
});

describe("needs and stock location endpoints (Phase 11)", () => {
  it("POST /needs stores valid optional location without leaking address to activity metadata", async () => {
    let captured;
    mock.method(docClient, "send", async (cmd) => {
      captured = cmd.input.TransactItems;
      return {};
    });

    const res = await handler(
      makeEvent("POST", "/needs", {
        shelterName: "Hope Shelter",
        item: "BLANKETS",
        quantity: 20,
        urgency: "HIGH",
        location: {
          address: "12 Relief Lane",
          city: "Delhi",
          postalCode: "110001",
          latitude: 28.6139,
          longitude: 77.209,
        },
      })
    );
    assert.equal(res.statusCode, 201);
    const body = JSON.parse(res.body);
    assert.deepEqual(body.location, {
      address: "12 Relief Lane",
      city: "Delhi",
      postalCode: "110001",
      latitude: 28.6139,
      longitude: 77.209,
    });
    assert.equal(captured[1].Put.Item.metadata.location, undefined);
    assert.equal(captured[1].Put.Item.metadata.address, undefined);
  });

  it("PATCH /needs/{id} clears location with REMOVE on null and skips no-op writes", async () => {
    const commands = [];
    const existing = {
      id: "need-loc1",
      shelterName: "Hope Shelter",
      item: "BLANKETS",
      quantity: 20,
      allocatedQuantity: 0,
      remainingQuantity: 20,
      deliveredQuantity: 0,
      urgency: "HIGH",
      location: { city: "Delhi", postalCode: "110001" },
      createdAt: "2026-12-19T10:00:00.000Z",
      updatedAt: "2026-12-19T10:00:00.000Z",
    };

    mock.method(docClient, "send", async (cmd) => {
      commands.push(cmd);
      if (cmd.constructor.name === "GetCommand") {
        return { Item: { ...existing } };
      }
      return {};
    });

    // No-op location update
    const noopRes = await handler(
      makeEvent("PATCH", "/needs/need-loc1", {
        location: { city: "Delhi", postalCode: "110001" },
      })
    );
    assert.equal(noopRes.statusCode, 200);
    assert.equal(commands.length, 1);

    // Clear location via null
    const clearRes = await handler(
      makeEvent("PATCH", "/needs/need-loc1", { location: null })
    );
    assert.equal(clearRes.statusCode, 200);
    const txCmd = commands.find((c) => c.constructor.name === "TransactWriteCommand");
    assert.ok(txCmd);
    assert.ok(txCmd.input.TransactItems[0].Update.UpdateExpression.includes("REMOVE #location"));
  });

  it("POST /stock and PATCH /stock/{id} store, clear, and ignore no-op locations", async () => {
    const commands = [];
    const stored = {
      id: "stock-loc1",
      collectionPoint: "Central Hub",
      item: "JACKETS",
      quantity: 15,
      availableQuantity: 15,
      location: { city: "Noida" },
      createdAt: "2026-12-19T10:00:00.000Z",
      updatedAt: "2026-12-19T10:00:00.000Z",
    };

    mock.method(docClient, "send", async (cmd) => {
      commands.push(cmd);
      if (cmd.constructor.name === "GetCommand") {
        return { Item: { ...stored } };
      }
      return {};
    });

    const createRes = await handler(
      makeEvent("POST", "/stock", {
        collectionPoint: "Central Hub",
        item: "JACKETS",
        quantity: 15,
        location: { city: "Noida", latitude: 28.5355, longitude: 77.391 },
      })
    );
    assert.equal(createRes.statusCode, 201);
    assert.equal(JSON.parse(createRes.body).location.city, "Noida");

    commands.length = 0;
    const noopRes = await handler(
      makeEvent("PATCH", "/stock/stock-loc1", { location: { city: "Noida" } })
    );
    assert.equal(noopRes.statusCode, 200);
    assert.equal(commands.length, 1);

    const clearRes = await handler(
      makeEvent("PATCH", "/stock/stock-loc1", { location: null })
    );
    assert.equal(clearRes.statusCode, 200);
    const txCmd = commands.find((c) => c.constructor.name === "TransactWriteCommand");
    assert.ok(txCmd);
    assert.ok(txCmd.input.TransactItems[0].Update.UpdateExpression.includes("REMOVE #location"));
  });

  it("rejects incomplete coordinates on POST /needs with 400", async () => {
    const res = await handler(
      makeEvent("POST", "/needs", {
        shelterName: "Hope Shelter",
        item: "FOOD",
        quantity: 10,
        urgency: "MEDIUM",
        location: { latitude: 28.6 },
      })
    );
    assert.equal(res.statusCode, 400);
    assert.equal(JSON.parse(res.body).error.code, "INCOMPLETE_COORDINATES");
  });
});
