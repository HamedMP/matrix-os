import type { z } from "zod/v4";

export interface ActionParam {
  type: "string" | "number" | "boolean" | "object" | "array";
  description?: string;
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  /** Compile-time regular-expression source used to validate string values. */
  pattern?: string;
  /** Safe, user-facing description returned when `pattern` does not match. */
  patternMessage?: string;
}

export interface DirectApi {
  method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
  url: string | ((params: Record<string, unknown>) => string);
  mapParams?: (params: Record<string, unknown>) => Record<string, string>;
  mapBody?: (params: Record<string, unknown>) => Record<string, unknown>;
  /** Header names and values are compile-time registry data, never caller input. */
  staticHeaders?: Readonly<Record<string, string>>;
  /**
   * The `If-Match` value for a conditional write, from a schema-validated
   * param; undefined sends none. Only the value comes from the caller.
   */
  ifMatch?: (params: Record<string, unknown>) => string | undefined;
}

export type IntegrationActionRisk = "read" | "write" | "destructive";
export type IntegrationConnectorKind = "pipedream" | "mcp_preset" | "managed_oauth";

export interface ServiceAction {
  description: string;
  params: Record<string, ActionParam>;
  risk: IntegrationActionRisk;
  /** Constraints only: schemas must not coerce or transform input. */
  paramsSchema?: z.ZodType;
  componentKey?: string;
  directApi?: DirectApi;
}

export interface ServiceDefinition {
  id: string;
  name: string;
  category: string;
  connectorKind: IntegrationConnectorKind;
  pipedreamApp?: string;
  mcpPreset?: {
    url: string;
    authMode: "oauth";
  };
  icon: string;
  logoUrl: string;
  description?: string;
  authType?: "oauth" | "keys";
  actions: Record<string, ServiceAction>;
}

export interface ConnectRequest {
  service: string;
  label?: string;
}

export interface CallRequest {
  service: string;
  action: string;
  params?: Record<string, unknown>;
  label?: string;
}

export interface ConnectResult {
  url: string;
  service: string;
}

export interface CallResult {
  data: unknown;
  service: string;
  action: string;
}
