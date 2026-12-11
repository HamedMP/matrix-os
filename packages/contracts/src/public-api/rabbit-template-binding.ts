import { APP_OS_OPERATIONS } from "#app-os/operations";
import { isPublicApiOperationName } from "#public-api/bindings";
import { isRabbitTemplateSessionPath } from "#rabbits/template-session";

const API_PATH = "/api/v1/";

/** Reuse the registered Rabbit gateway calls without widening the template proof paths. */
export function isRabbitTemplateBrowserBindingPath(method: string, path: string): boolean {
  if ((method === "GET" && path === "/api/system/info") || isRabbitTemplateSessionPath(method, path)) return true;
  if (method !== "POST" || !path.startsWith(`${API_PATH}rabbits.`)) return false;
  const name = path.slice(API_PATH.length);
  if (!isPublicApiOperationName(name)) return false;
  const operation = APP_OS_OPERATIONS[name];
  return operation.kind === "call" && operation.target === "gateway";
}
