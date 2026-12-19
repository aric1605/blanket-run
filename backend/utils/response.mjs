const JSON_HEADERS = Object.freeze({
  "Content-Type": "application/json",
});

// CORS is configured at API Gateway; do not add Access-Control-* headers here.
export function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: { ...JSON_HEADERS },
    body: JSON.stringify(payload),
  };
}

export function ok(data) {
  return jsonResponse(200, data);
}

export function created(data) {
  return jsonResponse(201, data);
}

export function errorResponse(statusCode, code, message) {
  return jsonResponse(statusCode, {
    error: {
      code,
      message,
    },
  });
}

export function badRequest(code, message) {
  return errorResponse(400, code, message);
}

export function notFound(code = "NOT_FOUND", message = "Resource not found.") {
  return errorResponse(404, code, message);
}

export function conflict(code, message) {
  return errorResponse(409, code, message);
}

export function internalError(message = "An unexpected error occurred.") {
  return errorResponse(500, "INTERNAL_ERROR", message);
}
