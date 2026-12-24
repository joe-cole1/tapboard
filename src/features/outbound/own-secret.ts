import type { OutboundConfig } from "./types.ts";

/** The one secret a destination can't be reached without, and the code for when it isn't there. */
export function ownSecret(config: OutboundConfig): {
  readonly configured: boolean;
  readonly available: boolean;
  readonly missingCode: "token_missing" | "password_missing" | "endpoint_missing";
} {
  switch (config.transport) {
    case "home_assistant":
      return {
        configured: config.authConfigured,
        available: config.authAvailable,
        missingCode: "token_missing",
      };
    case "webhook":
      return {
        configured: config.endpointConfigured,
        available: config.endpointAvailable,
        missingCode: "endpoint_missing",
      };
    case "mqtt": {
      // A broker without a user name lets everyone in.
      const open = config.username === null;
      return {
        configured: open || config.passwordConfigured,
        available: open || config.passwordAvailable,
        missingCode: "password_missing",
      };
    }
  }
}
