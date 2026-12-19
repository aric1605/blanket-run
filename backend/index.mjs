import { listActivity } from "./routes/activity.mjs";
import { getImpactAnalytics } from "./routes/analytics.mjs";
import { createClaim, listClaims, updateClaim } from "./routes/claims.mjs";
import { getShortageInsights } from "./routes/insights.mjs";
import { createNeed, listNeeds, updateNeed } from "./routes/needs.mjs";
import {
  getNotificationPreferences,
  subscribeExternalNotifications,
  unsubscribeExternalNotifications,
  updateNotificationPreferences,
} from "./routes/notificationPreferences.mjs";
import {
  listNotifications,
  markNotificationRead,
} from "./routes/notifications.mjs";
import {
  getDeliveryRecommendations,
  getMatchRecommendations,
} from "./routes/recommendations.mjs";
import { createStock, listStock, updateStock } from "./routes/stock.mjs";
import { resolveAuthContext } from "./utils/auth.mjs";
import { badRequest, internalError, notFound, ok } from "./utils/response.mjs";

function normalizePath(rawPath) {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    return "/";
  }
  const stripped = rawPath.replace(/\/+$/, "");
  return stripped.length === 0 ? "/" : stripped;
}

function compileRoute(method, pattern, handler) {
  const segments = pattern === "/" ? [] : pattern.split("/").filter(Boolean);
  return { method, pattern, segments, handler };
}

function matchPath(routeSegments, pathSegments) {
  if (routeSegments.length !== pathSegments.length) {
    return { matched: false, params: null, error: null };
  }

  const params = {};
  for (let i = 0; i < routeSegments.length; i += 1) {
    const expected = routeSegments[i];
    const actual = pathSegments[i];

    if (expected.startsWith(":")) {
      try {
        params[expected.slice(1)] = decodeURIComponent(actual);
      } catch {
        return {
          matched: true,
          params: null,
          error: badRequest("INVALID_PATH_PARAM", "Malformed URL parameter encoding."),
        };
      }
    } else if (expected !== actual) {
      return { matched: false, params: null, error: null };
    }
  }

  return { matched: true, params, error: null };
}

const routes = [
  compileRoute("GET", "/health", async () =>
    ok({
      status: "healthy",
      message: "Blanket Run backend is running!",
      timestamp: new Date().toISOString(),
    })
  ),
  // Phase 2 (Person A): Needs routes (/needs, /needs/:id)
  compileRoute("GET", "/needs", listNeeds),
  compileRoute("POST", "/needs", createNeed),
  compileRoute("PATCH", "/needs/:id", updateNeed),
  // Phase 3 (Person A): Stock routes (/stock, /stock/:id)
  compileRoute("GET", "/stock", listStock),
  compileRoute("POST", "/stock", createStock),
  compileRoute("PATCH", "/stock/:id", updateStock),
  // Phase 4 (Person A + Person B): Claims routes (/claims, /claims/:id)
  compileRoute("GET", "/claims", listClaims),
  compileRoute("POST", "/claims", createClaim),
  compileRoute("PATCH", "/claims/:id", updateClaim),
  // Phase 9 (Person A): Insights routes (/insights/shortages)
  compileRoute("GET", "/insights/shortages", getShortageInsights),
  // Phase 10 (Person A): Activity history route (/activity)
  compileRoute("GET", "/activity", listActivity),
  // Phase 16 (Person A): Static SNS notification preference/subscription routes BEFORE /:id
  compileRoute("GET", "/notifications/preferences", getNotificationPreferences),
  compileRoute("PATCH", "/notifications/preferences", updateNotificationPreferences),
  compileRoute("POST", "/notifications/subscriptions", subscribeExternalNotifications),
  compileRoute("DELETE", "/notifications/subscriptions", unsubscribeExternalNotifications),
  // Phase 12 (Person A): In-app notifications (/notifications, /notifications/:id)
  compileRoute("GET", "/notifications", listNotifications),
  compileRoute("PATCH", "/notifications/:id", markNotificationRead),
  // Phase 17 (Person A): Impact analytics
  compileRoute("GET", "/analytics/impact", getImpactAnalytics),
  // Phases 13–14 (Person A): Recommendations
  compileRoute("GET", "/recommendations/matches", getMatchRecommendations),
  compileRoute("GET", "/recommendations/deliveries", getDeliveryRecommendations),
];

export const handler = async (event, context) => {
  try {
    const method = event?.requestContext?.http?.method?.toUpperCase();
    const path = normalizePath(event?.rawPath);
    const query = event?.queryStringParameters || {};

    if (!method) {
      return badRequest(
        "INVALID_REQUEST",
        "Missing HTTP method in request event (expected HTTP API payload format 2.0)."
      );
    }
    if (method === "OPTIONS") {
    return {
        statusCode: 200,
        headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin":
            "https://blanket-run-z33xul.amplify.app",
        "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        },
        body: JSON.stringify({ message: "CORS preflight successful" }),
    };
    }

    const auth = resolveAuthContext(event);
    if (!auth.ok) {
      return auth.response;
    }

    const pathSegments = path === "/" ? [] : path.split("/").filter(Boolean);

    for (const route of routes) {
      if (route.method !== method) {
        continue;
      }

      const match = matchPath(route.segments, pathSegments);
      if (!match.matched) {
        continue;
      }
      if (match.error) {
        return match.error;
      }

      return await route.handler({ event, context, params: match.params, query, auth });
    }

    return notFound("NOT_FOUND", `Route not found: ${method} ${path}`);
  } catch (err) {
    console.error("Unhandled error in Lambda handler:", err);
    return internalError();
  }
};
