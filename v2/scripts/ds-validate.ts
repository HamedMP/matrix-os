import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync, Visitor, type VisitorObject } from "vite-plus";
import type { ComponentMeta } from "../packages/ui/src/meta.ts";
import { currentTheme, type Design, readDesign, renderTheme, root, themeFile, tokensFile } from "./ds-theme.ts";

type Rule = "raw-color" | "unknown-token" | "raw-element" | "limit" | "restyle" | "theme-drift";
type Finding = { file: string; line: number; rule: Rule; message: string; source: string };
type Report = (position: number, rule: Rule, message: string) => void;
type Color = { l: number; c: number; h: number; alpha: number };

function fromRgb(red: number, green: number, blue: number, alpha: number): Color {
  const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const r = linear(red),
    g = linear(green),
    b = linear(blue);
  const x = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const y = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const z = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * x - 2.428592205 * y + 0.4505937099 * z;
  const opponent = 0.0259040371 * x + 0.7827717662 * y - 0.808675766 * z;
  return {
    l: 0.2104542553 * x + 0.793617785 * y - 0.0040720468 * z,
    c: Math.hypot(a, opponent),
    h: (Math.atan2(opponent, a) * 180) / Math.PI,
    alpha,
  };
}

function color(value: string): Color | undefined {
  if (value.startsWith("#")) {
    const hex = value.length <= 5 ? value.slice(1).replace(/./g, "$&$&") : value.slice(1);
    const channel = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
    return fromRgb(channel(0), channel(2), channel(4), hex.length === 8 ? channel(6) : 1);
  }
  const [fn, x, y, z, opacity = "1"] = value
    .toLowerCase()
    .split(/[(),_/\s]+/)
    .filter(Boolean);
  if (!x || !y || !z) return;
  const ratio = (s: string, scale = 1) => parseFloat(s) / (s.endsWith("%") ? 100 : scale);
  const degrees = (s: string) =>
    parseFloat(s) * (s.endsWith("turn") ? 360 : s.endsWith("grad") ? 0.9 : s.endsWith("rad") ? 180 / Math.PI : 1);
  const alpha = ratio(opacity);
  if (fn === "oklch") {
    return { l: ratio(x), c: ratio(y) * (y.endsWith("%") ? 0.4 : 1), h: degrees(z), alpha };
  }
  if (fn?.startsWith("rgb")) return fromRgb(ratio(x, 255), ratio(y, 255), ratio(z, 255), alpha);
  if (!fn?.startsWith("hsl")) return;
  const light = ratio(z);
  const amplitude = ratio(y) * Math.min(light, 1 - light);
  const channel = (n: number) => {
    const k = (((n + degrees(x) / 30) % 12) + 12) % 12;
    return light - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return fromRgb(channel(0), channel(8), channel(4), alpha);
}

function colorAdvice(design: Design) {
  const roles = Object.entries(design.colors.light).map(([name, value]) => ({
    name,
    value: color(value),
  }));
  return (input: string) => {
    const target = color(input);
    const matches = (delta: number, angle: number) =>
      roles
        .filter(({ value }) => {
          if (!target || !value || Math.abs(target.alpha - value.alpha) > 0.00001) return false;
          const hue = Math.abs(target.h - value.h) % 360;
          return (
            Math.abs(target.l - value.l) <= delta &&
            Math.abs(target.c - value.c) <= delta &&
            (Math.min(target.c, value.c) < 0.00001 || Math.min(hue, 360 - hue) <= angle)
          );
        })
        .map(({ name }) => name);
    const exact = matches(0.00001, 0.00001);
    const names = exact.length ? exact : matches(0.02, 10);
    if (!names.length) return "Pick a color role from DESIGN.md.";
    return names.length === 1 ? `Use ${names[0]}.` : `Matches ${names.join(", ")} — choose by job.`;
  };
}

type Tailwind = {
  candidatesToCss(candidates: string[]): (string | null)[];
  theme: { namespace(prefix: string): Map<string, string> };
};

async function loadUtilities(design: Design): Promise<Tailwind> {
  const fromUi = createRequire(resolve(root, "packages/ui/package.json"));
  const defaults = readFileSync(fromUi.resolve("tailwindcss/theme.css"), "utf8");
  return fromUi("tailwindcss").__unstable__loadDesignSystem(defaults + "\n" + renderTheme(design));
}

const utility =
  /^-?(?:bg|text|border|divide|outline|ring|inset-ring|shadow|inset-shadow|drop-shadow|decoration|accent|caret|fill|stroke|from|via|to|placeholder|rounded|[mp][trblxyse]?|gap|space-[xy]|(?:min-|max-)?[wh]|size|inset|top|right|bottom|left|start|end|translate-[xy]|scroll-[mp][trblxyse]?)-[\w[(]/;
const rawColor = /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?![\w-])|\b(?:rgba?|hsla?|oklch)\([^)]*\)/gi;

function baseUtility(token: string) {
  let start = 0;
  let depth = 0;
  for (let i = 0; i < token.length; i++) {
    if (token[i] === "[" || token[i] === "(") depth++;
    if (token[i] === "]" || token[i] === ")") depth--;
    if (!depth && token[i] === ":") start = i + 1;
  }
  return token.slice(start).replace(/^!|!$/g, "");
}

function inspectTokens(design: Design, utilities: Tailwind) {
  const palette = utilities.theme.namespace("--color");
  const advice = colorAdvice(design);
  return (text: string, start: number, report: Report, css = false) => {
    const raw = (position: number, token: string, value: string) =>
      report(position, "raw-color", `${token} bypasses theme colors. ${advice(value)}`);
    for (const match of text.matchAll(rawColor)) {
      if (!text.slice(0, match.index).endsWith("url(")) raw(start + match.index, match[0], match[0]);
    }
    function classes(list: string, offset: number) {
      for (const { 0: token, index } of list.matchAll(/\S+/g)) {
        const candidate = baseUtility(token);
        if (!utility.test(candidate)) continue;
        const [compiled] = utilities.candidatesToCss([candidate]);
        if (!compiled) {
          report(
            offset + index,
            "unknown-token",
            `${token} has no matching utility. Use a DESIGN.md token or a Tailwind default.`,
          );
          continue;
        }
        const name = /var\(--color-([\w-]+)\)/.exec(compiled)?.[1];
        const value = name && palette.get(name);
        if (value) raw(offset + index, token, value);
      }
    }
    if (!css) return classes(text, start);
    for (const match of text.matchAll(/@apply\s+([^;}]+)/g)) {
      const list = match[1];
      if (list) classes(list, start + match.index + match[0].length - list.length);
    }
  };
}

type NodeOf<K extends keyof VisitorObject> = Parameters<NonNullable<VisitorObject[K]>>[0];
type Expression = NodeOf<"JSXExpressionContainer">["expression"];

function templateParts(node: NodeOf<"TemplateLiteral">, visit: (text: string, start: number) => void) {
  node.quasis.forEach((part, i) => {
    let text = part.value.raw;
    if (i > 0) text = text.replace(/^\S+/, (prefix) => " ".repeat(prefix.length));
    if (!part.tail) text = text.replace(/\S+$/, "");
    visit(text, part.start + 1);
  });
}

function literal(node: Expression | null | undefined) {
  if (node?.type === "Literal") return node.value;
  if (node?.type === "TemplateLiteral" && !node.expressions.length) return node.quasis[0]?.value.cooked;
  return undefined;
}

function readProp(attr: NodeOf<"JSXAttribute">) {
  const value = attr.value;
  return value?.type === "JSXExpressionContainer" ? value.expression : value;
}

function checkOverrides(node: Expression, classes: boolean, allowed: string[], report: Report, name: string) {
  const check = (key: string, start: number) => {
    if (allowed.some((pattern) => (pattern.endsWith("*") ? key.startsWith(pattern.slice(0, -1)) : key === pattern)))
      return;
    const fix = allowed.length ? `Use ${allowed.join(", ")}.` : "Remove the override.";
    report(start, "restyle", `${key} overrides ${name}'s shared ${classes ? "classes" : "styles"}. ${fix}`);
  };
  const checkClasses = (value: string, start: number) => {
    for (const token of value.matchAll(/\S+/g)) check(token[0], start + token.index);
  };
  const walk = (expr: Expression) => {
    if (expr.type === "ConditionalExpression") {
      walk(expr.consequent);
      walk(expr.alternate);
    } else if (expr.type === "LogicalExpression") {
      if (expr.operator !== "&&") walk(expr.left);
      walk(expr.right);
    } else if (expr.type === "ObjectExpression") {
      for (const prop of expr.properties) {
        if (prop.type !== "Property") continue;
        const key = prop.key;
        if (key.type === "Identifier" && !prop.computed) check(key.name, key.start);
        if (key.type === "Literal" && typeof key.value === "string") check(key.value, key.start);
      }
    } else if (classes && expr.type === "CallExpression") {
      for (const arg of expr.arguments) if (arg.type !== "SpreadElement") walk(arg);
    } else if (classes && expr.type === "ArrayExpression") {
      for (const item of expr.elements) if (item && item.type !== "SpreadElement") walk(item);
    } else if (classes && expr.type === "TemplateLiteral") {
      templateParts(expr, checkClasses);
      for (const expression of expr.expressions) walk(expression);
    } else if (classes) {
      const value = literal(expr);
      if (typeof value === "string") checkClasses(value, expr.start + 1);
    }
  };
  walk(node);
}

function checkComponents(file: string, metas: ComponentMeta[], report: Report) {
  const counts = new Map<ComponentMeta, number>();
  const components = new Map<string, ComponentMeta>();
  const replacements = new Map<string, ComponentMeta>();
  for (const meta of metas) {
    for (const name of [meta.component, ...(meta.aliases ?? [])]) {
      if (/^[A-Z]/.test(name)) components.set(name, meta);
    }
    for (const name of meta.replaces ?? []) replacements.set(name, meta);
  }
  return (element: NodeOf<"JSXElement">) => {
    const { name, attributes } = element.openingElement;
    if (name.type !== "JSXIdentifier") return;
    const replacement = replacements.get(name.name);
    const meta = components.get(name.name) ?? replacement;
    if (!meta) return;
    const advice = meta.whenNotToUse.map(({ when, why, instead }) => `${when} — "${why}" "${instead}"`).join(" ");
    const explain: Report = (position, rule, message) => report(position, rule, `${message} ${advice}`.trim());
    if (replacement) {
      if (!file.startsWith("packages/ui/src/components/")) {
        explain(
          name.start,
          "raw-element",
          `<${name.name}> bypasses the shared component. Use <${replacement.component}>.`,
        );
      }
      return;
    }
    const { maxLabelChars, maxPerView } = meta.limits ?? {};
    if (maxLabelChars !== undefined) {
      const label = element.children
        .map((child) => {
          if (child.type === "JSXText") return child.value.trim().replace(/\s+/g, " ");
          const value = child.type === "JSXExpressionContainer" && literal(child.expression);
          return typeof value === "string" ? value : "";
        })
        .join("");
      if ([...label].length > maxLabelChars) {
        explain(name.start, "limit", `${meta.component} label exceeds ${maxLabelChars} characters. Shorten it to fit.`);
      }
    }
    for (const attr of attributes) {
      if (attr.type !== "JSXAttribute" || attr.name.type !== "JSXIdentifier") continue;
      const key = attr.name.name;
      const value = readProp(attr);
      if (!value) continue;
      if (maxPerView && key === maxPerView.prop && literal(value) === maxPerView.value) {
        const count = (counts.get(meta) ?? 0) + 1;
        counts.set(meta, count);
        if (count > maxPerView.max) {
          explain(
            attr.start,
            "limit",
            `${meta.component} ${key}="${maxPerView.value}" exceeds ${maxPerView.max} per view. Remove the extra instance or change ${key}.`,
          );
        }
      }
      const allowed = key === "className" ? meta.allowedClasses : key === "style" ? meta.allowedStyles : undefined;
      if (allowed && !file.startsWith("packages/ui/src/components/"))
        checkOverrides(value, key === "className", allowed, explain, meta.component);
    }
  };
}

export async function createValidator(design: Design, metas: ComponentMeta[]) {
  const inspect = inspectTokens(design, await loadUtilities(design));
  return (file: string, source: string): Finding[] => {
    const findings: Finding[] = [];
    const lines = source.split("\n");
    const report: Report = (position, rule, message) => {
      const line = source.slice(0, position).split("\n").length;
      findings.push({ file, line, rule, message, source: lines[line - 1]?.trim() ?? "" });
    };
    if (file.endsWith(".css")) {
      const css = source.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));
      inspect(css, 0, report, true);
    } else {
      const visitor = new Visitor({
        JSXElement: checkComponents(file, metas, report),
        Literal(node) {
          if (typeof node.value === "string") inspect(node.value, node.start + 1, report);
        },
        TemplateLiteral(node) {
          templateParts(node, (text, start) => inspect(text, start, report));
        },
      });
      visitor.visit(parseSync(file, source).program);
    }
    return findings.toSorted((a, b) => a.line - b.line);
  };
}

export function themeDrift(design: Design, css: string): Finding[] {
  return css === renderTheme(design)
    ? []
    : [
        {
          file: themeFile,
          line: 1,
          rule: "theme-drift",
          source: "",
          message: "Generated theme differs from DESIGN.md. Run node scripts/ds-theme.ts.",
        },
      ];
}

type Baseline = Record<string, number>;

export function reconcile(findings: Finding[], baseline: Baseline) {
  const remaining: Baseline = {};
  const errors = findings.filter((finding) => {
    const key = `${finding.file}|${finding.rule}|${finding.source}`;
    const count = remaining[key] ?? 0;
    if (finding.rule === "theme-drift" || count >= (baseline[key] ?? 0)) return true;
    remaining[key] = count + 1;
    return false;
  });
  const stale = Object.keys(baseline).filter((key) => remaining[key] !== baseline[key]);
  return { errors, remaining, stale };
}

export function isSource(file: string) {
  return (
    /\.(tsx?|css)$/.test(file) &&
    !/(?:^|\/)(?:__tests__|tests?|__fixtures__)\/|\/theme\.css$|\/ui\/src\/tokens\.ts$|\.(?:meta|test|spec)\.(?:tsx?|css)$/.test(
      file,
    )
  );
}

export function isUiFile(file: string) {
  return /^(apps\/(web|desktop)|packages\/ui)\/src\//.test(file) && isSource(file);
}

export function relativeFile(path: string) {
  return relative(root, resolve(path));
}

export function hookFile() {
  const input = JSON.parse(readFileSync(0, "utf8"));
  return input?.tool_input?.file_path as string | undefined;
}

async function loadMetas() {
  const files = globSync("packages/ui/src/components/**/*.meta.ts", { cwd: root });
  return Promise.all(
    files.map(async (file) => {
      const module = await import(pathToFileURL(resolve(root, file)).href);
      const meta = Object.values(module).find((value) => value && typeof value === "object" && "component" in value);
      if (!meta) throw new Error(`${file} must export a ComponentMeta object.`);
      return meta as ComponentMeta;
    }),
  );
}

export async function validate(files?: string[], ci = false) {
  const design = readDesign();
  const scan = await createValidator(design, await loadMetas());
  const paths = files ?? globSync("{packages,apps}/*/src/**/*.{ts,tsx,css}", { cwd: root }).filter(isUiFile);
  const findings = paths.flatMap((file) => {
    if (file === themeFile || file === tokensFile || !/\.(tsx?|css)$/.test(file)) return [];
    return scan(file, readFileSync(resolve(root, file), "utf8"));
  });
  if (!files || files.includes(themeFile) || files.includes("DESIGN.md")) {
    findings.push(...themeDrift(design, currentTheme()));
  }
  const baseline = resolve(root, "ds-baseline.json");
  const { errors, remaining, stale } = reconcile(findings, JSON.parse(readFileSync(baseline, "utf8")));
  const messages = errors.map(({ file, line, rule, message }) => `${file}:${line} ${rule} ${message}`);
  if (!files && stale.length) {
    if (ci) {
      for (const key of stale)
        messages.push(`ds-baseline.json:1 stale-baseline ${key} has fewer matches. Run node scripts/ds-validate.ts.`);
    } else {
      writeFileSync(baseline, JSON.stringify(remaining, null, 2) + "\n");
    }
  }
  return messages;
}

if (import.meta.main) {
  const hook = process.argv.includes("--hook");
  try {
    const path = hook && hookFile();
    const file = path && relativeFile(path);
    if (hook && (!file || !isUiFile(file) || !existsSync(resolve(root, file)))) process.exit(0);
    const messages = await validate(file ? [file] : undefined, process.argv.includes("--ci"));
    if (messages.length) {
      console.error(messages.join("\n"));
      process.exitCode = hook ? 2 : 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = hook ? 2 : 1;
  }
}
