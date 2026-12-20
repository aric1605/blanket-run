import { errorResponse } from "./response.mjs";

export const AUTH_MODES = Object.freeze({
  DISABLED: "DISABLED",
  REQUIRED: "REQUIRED",
});

export const ALLOWED_ROLES = Object.freeze([
  "VOLUNTEER",
  "SHELTER",
  "COLLECTION",
  "ADMIN",
]);

const ALLOWED_ROLE_SET = new Set(ALLOWED_ROLES);
const OWNERSHIP_INPUT_FIELDS = new Set([
  "ownerUserId",
  "ownerDisplayName",
  "volunteerUserId",
  "needOwnerUserId",
  "stockOwnerUserId",
]);

export function resolveAuthMode() {
  const raw = process.env.AUTH_MODE;
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return {
      ok: false,
      error: errorResponse(
        500,
        "INVALID_AUTH_CONFIG",
        "AUTH_MODE must be explicitly configured as DISABLED or REQUIRED."
      ),
    };
  }
  const normalized = String(raw).trim().toUpperCase();
  if (normalized === AUTH_MODES.DISABLED || normalized === AUTH_MODES.REQUIRED) {
    return { ok: true, mode: normalized };
  }
  return {
    ok: false,
    error: errorResponse(
      500,
      "INVALID_AUTH_CONFIG",
      "Invalid AUTH_MODE configuration. Expected DISABLED or REQUIRED."
    ),
  };
}

function isValidHttpsIssuer(rawIssuer) {
  if (typeof rawIssuer !== "string") return false;
  const trimmed = rawIssuer.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function parseGroups(rawGroups) {
  if (rawGroups === undefined || rawGroups === null) {
    return { ok: true, roles: [] };
  }
  let list;
  if (Array.isArray(rawGroups)) {
    if (!rawGroups.every((g) => typeof g === "string")) {
      return { ok: false };
    }
    list = rawGroups;
  } else if (typeof rawGroups === "string") {
    const trimmed = rawGroups.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (!Array.isArray(parsed) || !parsed.every((g) => typeof g === "string")) {
          return { ok: false };
        }
        list = parsed;
      } catch {
        // API Gateway HTTP API v2.0 sometimes serializes groups as "[GROUP_A GROUP_B]".
        list = trimmed.slice(1, -1).split(/[\s,]+/).filter(Boolean);
      }
    } else if (trimmed.length > 0) {
      list = trimmed.split(/[\s,]+/).filter(Boolean);
    } else {
      list = [];
    }
  } else {
    return { ok: false };
  }

  return {
    ok: true,
    roles: [...new Set(list.map((g) => g.trim().toUpperCase()).filter((g) => ALLOWED_ROLE_SET.has(g)))],
  };
}

function unauthorized(code = "UNAUTHORIZED", message = "Authentication required.") {
  return errorResponse(401, code, message);
}

function forbidden(message = "You do not have permission to perform this action.") {
  return errorResponse(403, "FORBIDDEN", message);
}

/**
 * Extracts verified identity from API Gateway HTTP API v2.0 JWT authorizer claims.
 * Never logs raw tokens, headers, or claims.
 */
export function resolveAuthContext(event) {
  const modeRes = resolveAuthMode();
  if (!modeRes.ok) {
    return { ok: false, mode: "INVALID", user: null, response: modeRes.error };
  }
  const mode = modeRes.mode;
  if (mode === AUTH_MODES.DISABLED) {
    return { ok: true, mode, user: null };
  }

  // Fail closed when REQUIRED mode lacks valid issuer or client configuration.
  const expectedIssuer = process.env.COGNITO_ISSUER?.trim();
  const expectedClientId = process.env.COGNITO_APP_CLIENT_ID?.trim();
  if (!isValidHttpsIssuer(expectedIssuer) || !expectedClientId) {
    return {
      ok: false,
      mode: "INVALID",
      user: null,
      response: errorResponse(
        500,
        "INVALID_AUTH_CONFIG",
        "AUTH_MODE=REQUIRED requires valid COGNITO_ISSUER (https URL) and COGNITO_APP_CLIENT_ID."
      ),
    };
  }

  const claims = event?.requestContext?.authorizer?.jwt?.claims;
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) {
    return {
      ok: true,
      mode,
      user: null,
      authError: unauthorized("UNAUTHORIZED", "Verified authentication claims are required."),
    };
  }

  const tokenUse = typeof claims.token_use === "string" ? claims.token_use : "";
  if (tokenUse !== "access") {
    return {
      ok: true,
      mode,
      user: null,
      authError: unauthorized("INVALID_TOKEN_TYPE", "A valid access token is required."),
    };
  }

  if (claims.iss !== expectedIssuer) {
    return {
      ok: true,
      mode,
      user: null,
      authError: unauthorized("INVALID_ISSUER", "Token issuer is not trusted."),
    };
  }

  if (claims.client_id !== expectedClientId) {
    return {
      ok: true,
      mode,
      user: null,
      authError: unauthorized("INVALID_CLIENT", "Token client is not authorized."),
    };
  }

  const expNum = Number(claims.exp);
  const nowSec = Math.floor(Date.now() / 1000);
  if (
    claims.exp === undefined ||
    claims.exp === null ||
    claims.exp === "" ||
    !Number.isFinite(expNum) ||
    !Number.isInteger(expNum) ||
    expNum <= nowSec
  ) {
    return {
      ok: true,
      mode,
      user: null,
      authError: unauthorized("TOKEN_EXPIRED", "Your session has expired or lacks a valid expiry."),
    };
  }

  const sub = typeof claims.sub === "string" ? claims.sub.trim() : "";
  if (!sub || sub.length > 128) {
    return {
      ok: true,
      mode,
      user: null,
      authError: unauthorized("UNAUTHORIZED", "Authenticated subject identifier is missing or invalid."),
    };
  }

  const groupRes = parseGroups(claims["cognito:groups"]);
  if (!groupRes.ok) {
    return {
      ok: true,
      mode,
      user: null,
      authError: unauthorized("INVALID_GROUPS_CLAIM", "Authenticated group claims are malformed."),
    };
  }
  const roles = groupRes.roles;
  const rawDisplay =
    (typeof claims.name === "string" && claims.name.trim()) ||
    (typeof claims.preferred_username === "string" && claims.preferred_username.trim()) ||
    (typeof claims.username === "string" && claims.username.trim()) ||
    sub;

  const verifiedEmail =
    typeof claims.email === "string" && claims.email.includes("@")
      ? claims.email.trim().toLowerCase().slice(0, 160)
      : null;
  const emailVerified =
    claims.email_verified === true || claims.email_verified === "true";

  return {
    ok: true,
    mode,
    user: {
      userId: sub,
      displayName: rawDisplay.slice(0, 100),
      roles,
      ...(verifiedEmail ? { email: verifiedEmail, emailVerified } : {}),
    },
  };
}

export function isAdmin(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes("ADMIN"));
}

export function hasRole(user, role) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes(role));
}

export function hasAnyRole(user, allowedRoles = []) {
  if (!user || !Array.isArray(user.roles)) return false;
  return allowedRoles.some((role) => user.roles.includes(role));
}

export function requireAuth(auth, allowedRoles = []) {
  const resolved = auth || { ok: true, mode: AUTH_MODES.DISABLED, user: null };
  if (!resolved.ok) {
    return { ok: false, response: resolved.response };
  }
  if (resolved.mode === AUTH_MODES.DISABLED) {
    return { ok: true, disabled: true, user: null };
  }
  if (!resolved.user) {
    return { ok: false, response: resolved.authError || unauthorized() };
  }
  if (allowedRoles.length > 0 && !hasAnyRole(resolved.user, allowedRoles)) {
    return { ok: false, response: forbidden() };
  }
  return { ok: true, disabled: false, user: resolved.user };
}

/**
 * Checks whether the verified user may mutate a record owned by `ownerUserId`.
 * Legacy unowned records (`!ownerUserId`) may ONLY be mutated by ADMIN.
 */
export function canMutateOwnedRecord(user, ownerUserId) {
  if (!user) return false;
  if (isAdmin(user)) return true;
  return typeof ownerUserId === "string" && ownerUserId.length > 0 && ownerUserId === user.userId;
}

export function findDisallowedOwnershipField(body) {
  if (!body || typeof body !== "object") return null;
  return Object.keys(body).find((key) => OWNERSHIP_INPUT_FIELDS.has(key)) || null;
}

/**
 * Redacts exact facility street address / postal code / coordinates unless the viewer
 * is in DISABLED mode, is ADMIN, owns the record, or has a linked active claim.
 */
export function redactLocation(location, { canViewExact = false } = {}) {
  if (!location || typeof location !== "object") return undefined;
  if (canViewExact) return location;
  if (typeof location.city === "string" && location.city.trim()) {
    return { city: location.city.trim() };
  }
  return undefined;
}

export function canViewExactLocation(user, record, { allowedEntityIds = null } = {}) {
  if (!user) return true; // DISABLED mode
  if (isAdmin(user)) return true;
  if (record?.ownerUserId && record.ownerUserId === user.userId) return true;
  if (allowedEntityIds && record?.id && allowedEntityIds.has(record.id)) return true;
  return false;
}

export { forbidden, unauthorized };
