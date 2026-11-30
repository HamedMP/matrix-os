/**
 * Parse factory (`.yaml`) and role (`.md` with YAML front matter) files into
 * validated values, or issues with paths. YAML is parsed with the core schema,
 * no custom tags and bounded aliases, so a hostile file cannot expand.
 */
import { YAMLParseError, parse as parseYaml } from "yaml";
import {
  FACTORY_FILE_LIMITS, FactoryDefinitionSchema, RoleTemplateSchema, factoryIssuesFromZod, validateFactoryGraph,
  type FactoryDefinition, type FactoryGraphRoles, type FactoryIssue, type RoleTemplate,
} from "@matrix-os/contracts/factory";

export type ParseResult<T> = { ok: true; value: T } | { ok: false; issues: FactoryIssue[] };

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

function yamlValue(text: string): ParseResult<unknown> {
  try {
    return { ok: true, value: parseYaml(text, { schema: "core", maxAliasCount: 50, prettyErrors: false, uniqueKeys: true }) };
  } catch (error) {
    if (error instanceof YAMLParseError) {
      const line = error.linePos?.[0]?.line;
      return { ok: false, issues: [{ code: "invalid_schema", path: line ? [`line ${line}`] : [], message: "The file is not valid YAML" }] };
    }
    throw error;
  }
}

function oversize(content: string, max: number): ParseResult<never> | null {
  return Buffer.byteLength(content, "utf8") > max
    ? { ok: false, issues: [{ code: "invalid_schema", path: [], message: `The file is over ${Math.round(max / 1024)} KiB` }] }
    : null;
}

/** Parse and validate a factory file, including graph rules (and role checks when `roles` is given). */
export function parseFactoryFile(content: string, options: { expectedId?: string; roles?: FactoryGraphRoles } = {}): ParseResult<FactoryDefinition> {
  const tooBig = oversize(content, FACTORY_FILE_LIMITS.factoryBytes);
  if (tooBig) return tooBig;
  const yaml = yamlValue(content);
  if (!yaml.ok) return yaml;
  const parsed = FactoryDefinitionSchema.safeParse(yaml.value);
  if (!parsed.success) return { ok: false, issues: factoryIssuesFromZod(parsed.error) };
  const issues = validateFactoryGraph(parsed.data, options.roles);
  if (options.expectedId && parsed.data.id !== options.expectedId) {
    issues.unshift({ code: "invalid_schema", path: ["id"], message: `The id must match the file name (${options.expectedId})` });
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: parsed.data };
}

/** Parse and validate a role file: YAML front matter plus Markdown instructions. */
export function parseRoleFile(content: string, options: { expectedId?: string } = {}): ParseResult<RoleTemplate> {
  const tooBig = oversize(content, FACTORY_FILE_LIMITS.roleBytes);
  if (tooBig) return tooBig;
  const match = FRONT_MATTER.exec(content);
  if (!match) return { ok: false, issues: [{ code: "invalid_schema", path: [], message: "The role needs YAML front matter between --- lines" }] };
  const yaml = yamlValue(match[1]!);
  if (!yaml.ok) return yaml;
  if (!yaml.value || typeof yaml.value !== "object" || Array.isArray(yaml.value)) {
    return { ok: false, issues: [{ code: "invalid_schema", path: [], message: "The front matter must be a mapping" }] };
  }
  if ("instructions" in yaml.value) {
    return { ok: false, issues: [{ code: "invalid_schema", path: ["instructions"], message: "Write instructions below the front matter" }] };
  }
  const parsed = RoleTemplateSchema.safeParse({ ...yaml.value, instructions: match[2]!.trim() });
  if (!parsed.success) return { ok: false, issues: factoryIssuesFromZod(parsed.error) };
  if (options.expectedId && parsed.data.id !== options.expectedId) {
    return { ok: false, issues: [{ code: "invalid_schema", path: ["id"], message: `The id must match the file name (${options.expectedId})` }] };
  }
  return { ok: true, value: parsed.data };
}
