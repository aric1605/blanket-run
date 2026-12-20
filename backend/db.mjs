import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";

export const AWS_REGION = process.env.AWS_REGION || "ap-south-1";

export const TABLES = Object.freeze({
  NEEDS: process.env.NEEDS_TABLE || "BlanketRun-Needs",
  STOCK: process.env.STOCK_TABLE || "BlanketRun-Stock",
  CLAIMS: process.env.CLAIMS_TABLE || "BlanketRun-Claims",
  ACTIVITY: process.env.ACTIVITY_TABLE || "BlanketRun-Activity",
  NOTIFICATIONS: process.env.NOTIFICATIONS_TABLE || "BlanketRun-Notifications",
  NOTIFICATION_PREFERENCES:
    process.env.NOTIFICATION_PREFERENCES_TABLE || "BlanketRun-NotificationPreferences",
});

// Reuse one client across warm Lambda invocations.
const dynamoClient = new DynamoDBClient({ region: AWS_REGION });

export const docClient = DynamoDBDocumentClient.from(dynamoClient, {
  marshallOptions: {
    removeUndefinedValues: true,
  },
});
