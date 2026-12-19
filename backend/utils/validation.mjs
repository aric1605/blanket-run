export const ALLOWED_ITEMS = Object.freeze([
  "BLANKETS",
  "JACKETS",
  "FOOD",
  "MEDICINE",
]);

export const ALLOWED_URGENCY = Object.freeze(["HIGH", "MEDIUM", "LOW"]);

export const CLAIM_STATUSES = Object.freeze([
  "CLAIMED",
  "PICKED_UP",
  "DELIVERED",
  "CANCELLED",
]);

export const MAX_QUANTITY = 10000;
export const MAX_NAME_LENGTH = 100;
export const MAX_ID_LENGTH = 128;

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

function pass(value) {
  return { ok: true, value };
}

export function parseJsonBody(event) {
  if (!event || event.body === undefined || event.body === null || event.body === "") {
    return fail("EMPTY_BODY", "Request body is required.");
  }

  let rawBody;
  if (typeof event.body === "string") {
    rawBody = event.isBase64Encoded
      ? Buffer.from(event.body, "base64").toString("utf8")
      : event.body;
  } else {
    return fail("INVALID_JSON", "Request body must be a JSON string.");
  }

  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return fail("INVALID_JSON", "Request body must be valid JSON.");
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("INVALID_BODY", "Request body must be a JSON object.");
  }

  return pass(parsed);
}

export function validateNonEmptyString(value, fieldName, maxLength = MAX_NAME_LENGTH) {
  if (typeof value !== "string") {
    return fail("INVALID_INPUT", `${fieldName} must be a non-empty string.`);
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return fail("INVALID_INPUT", `${fieldName} must not be empty.`);
  }

  if (trimmed.length > maxLength) {
    return fail("INVALID_INPUT", `${fieldName} must be at most ${maxLength} characters.`);
  }

  return pass(trimmed);
}

export function validateItem(value) {
  if (typeof value !== "string" || !ALLOWED_ITEMS.includes(value)) {
    return fail(
      "INVALID_ITEM",
      `item must be one of: ${ALLOWED_ITEMS.join(", ")}.`
    );
  }

  return pass(value);
}

export function validateUrgency(value) {
  if (typeof value !== "string" || !ALLOWED_URGENCY.includes(value)) {
    return fail(
      "INVALID_URGENCY",
      `urgency must be one of: ${ALLOWED_URGENCY.join(", ")}.`
    );
  }

  return pass(value);
}

export function validateQuantity(value, fieldName = "quantity") {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return fail("INVALID_QUANTITY", `${fieldName} must be a positive integer.`);
  }

  if (value <= 0 || value > MAX_QUANTITY) {
    return fail(
      "INVALID_QUANTITY",
      `${fieldName} must be between 1 and ${MAX_QUANTITY}.`
    );
  }

  return pass(value);
}

export function validateId(value, fieldName = "id") {
  const result = validateNonEmptyString(value, fieldName, MAX_ID_LENGTH);
  if (!result.ok) {
    return result;
  }

  if (/\s/.test(result.value)) {
    return fail("INVALID_ID", `${fieldName} must not contain whitespace.`);
  }

  return result;
}
