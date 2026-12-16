/** agent.board, agent.status, bot.card and routine.card. Status words and colours are the owner's theme tokens. */
import type { BlackboardStatusState } from "@matrix-os/brand/themes/blackboard/index";
import { agentBoardManifest, agentStatusManifest, botCardManifest, routineCardManifest } from "../manifests/agents.js";
import { StatusSchema } from "../manifests/data.js";
import { defineBlock } from "../manifest.js";
import { formatValue, rowKey, rowsOf } from "../format.js";
import { useStartingAt } from "../hooks.js";
import { label, quiet, rowButton, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { colorFor, initial, num, record, text } from "../values.js";
import { WEEKDAY_KEYS, weekdayLetters } from "../calendar/dates.js";

/** Columns in the order the owner acts on them. */
const BOARD_ORDER: BlackboardStatusState[] = ["needs-you", "working", "done", "failed", "idle"];

function statusOf(value: unknown): BlackboardStatusState {
  const parsed = StatusSchema.safeParse(value);
  return parsed.success ? parsed.data : "idle";
}

function Dot({ status }: { status: BlackboardStatusState }) {
  return <span aria-hidden style={{ width: 8, height: 8, flex: "none", borderRadius: 4, background: `var(--status-${status})` }} />;
}

export const agentBoard = defineBlock({
  manifest: agentBoardManifest,
  Component: ({ node, props, data, emit }) => {
    const { statusWords } = useBlockTheme();
    const selectable = Boolean(node.actions?.agentSelect);
    const agents = rowsOf(data.agents, 200).map((row, index) => ({ row, key: rowKey(row, index), name: text(row.name, 60), status: statusOf(row.status) }));
    const columns = BOARD_ORDER.map((status) => ({ status, agents: agents.filter((agent) => agent.status === status) })).filter((column) => column.agents.length > 0);
    return (
      <section aria-label={props.label || "Agents"} style={{ ...surface, display: "grid", gridAutoFlow: "column", gridAutoColumns: "minmax(140px, 1fr)", gap: "calc(var(--space) * 1.5)", overflowX: "auto" }}>
        {columns.map((column) => (
          <div key={column.status} style={{ display: "grid", gap: "var(--space)", alignContent: "start" }}>
            <h3 style={{ ...label, fontWeight: 400, display: "flex", alignItems: "center", gap: 6 }}>
              <Dot status={column.status} />
              {statusWords[column.status]}
            </h3>
            <ul aria-label={statusWords[column.status]} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
              {column.agents.map((agent) => {
                const content = (
                  <>
                    <span aria-hidden style={{ width: 24, height: 24, flex: "none", borderRadius: 12, background: colorFor(agent.name), color: "var(--bg)", display: "grid", placeItems: "center", fontSize: 11 }}>{initial(agent.name)}</span>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{agent.name}</span>
                  </>
                );
                const style = { ...rowButton, background: "var(--s2)", fontSize: 14 };
                return (
                  <li key={agent.key}>
                    {selectable ? (
                      <button type="button" aria-label={agent.name || "Open agent"} onClick={() => emit("agentSelect", { row: agent.row })} style={style}>{content}</button>
                    ) : (
                      <div style={{ ...style, cursor: "default" }}>{content}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </section>
    );
  },
});

export const agentStatus = defineBlock({
  manifest: agentStatusManifest,
  Component: ({ data }) => {
    const { statusWords } = useBlockTheme();
    const status = statusOf(data.status);
    const activity = text(data.activity, 120);
    return (
      <span role="status" style={{ display: "inline-flex", alignItems: "center", gap: 8, minHeight: 28, maxWidth: "100%", padding: "0 12px", borderRadius: 14, background: "var(--s3)", fontSize: 13 }}>
        <Dot status={status} />
        <span>{statusWords[status]}</span>
        {activity ? <span style={{ color: "var(--mu)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{activity}</span> : null}
      </span>
    );
  },
});

export const botCard = defineBlock({
  manifest: botCardManifest,
  Component: ({ data, emit }) => {
    const bot = record(data.bot);
    const id = text(bot.id, 80);
    const name = text(bot.name, 60) || "Bot";
    const [enabled, setEnabled] = useStartingAt(bot.enabled === true, bot.enabled === true);
    const where = [text(bot.schedule, 60), text(bot.destination, 40)].filter(Boolean).join(" · ");
    const tools = Array.isArray(bot.tools) ? [...new Set(bot.tools.filter((tool): tool is string => typeof tool === "string").map((tool) => tool.slice(0, 24)))].slice(0, 8) : [];
    const summary = text(bot.summary, 400);
    return (
      <article aria-label={name} style={{ ...surface, display: "grid", gap: "calc(var(--space) * 1.5)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "calc(var(--space) * 1.5)" }}>
          <span aria-hidden style={{ width: 36, height: 36, flex: "none", borderRadius: 18, background: colorFor(name), color: "var(--bg)", display: "grid", placeItems: "center" }}>{initial(name)}</span>
          <span style={{ display: "grid", flex: 1, minWidth: 0 }}>
            <span>{name}</span>
            {where ? <span style={{ ...label, fontSize: 12 }}>{where}</span> : null}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label={name}
            onClick={() => {
              setEnabled(!enabled);
              emit("toggle", { id, enabled: !enabled });
            }}
            style={{ minHeight: 44, minWidth: 52, display: "grid", placeItems: "center", padding: 0, background: "transparent", border: 0, cursor: "pointer" }}
          >
            <span aria-hidden style={{ width: 44, height: 24, borderRadius: 12, background: enabled ? "var(--ok)" : "var(--s3)", display: "flex", alignItems: "center", justifyContent: enabled ? "flex-end" : "flex-start", padding: 3, boxSizing: "border-box" }}>
              <span style={{ width: 18, height: 18, borderRadius: 9, background: "var(--bg)" }} />
            </span>
          </button>
        </div>
        {tools.length > 0 ? (
          <ul aria-label="Tools" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: 6 }}>
            {tools.map((tool) => <li key={tool} style={{ ...quiet, fontSize: 12, padding: "2px 10px", borderRadius: 12, background: "var(--s3)" }}>{tool}</li>)}
          </ul>
        ) : null}
        {summary ? <p style={{ ...quiet, borderTop: "1px solid var(--ln)", paddingTop: "calc(var(--space) * 1.5)" }}>{summary}</p> : null}
      </article>
    );
  },
});

export const routineCard = defineBlock({
  manifest: routineCardManifest,
  Component: ({ data }) => {
    const theme = useBlockTheme();
    const routine = record(data.routine);
    const name = text(routine.name, 60) || "Routine";
    const days = new Set(Array.isArray(routine.days) ? routine.days.filter((day): day is string => typeof day === "string").map((day) => day.slice(0, 3).toLowerCase()) : []);
    const letters = weekdayLetters(theme);
    const runs = num(routine.runs);
    const next = formatValue(routine.next, "date:MMM d", theme);
    const footer = [next ? `next ${next}` : "", runs !== null ? `ran ${runs} ${runs === 1 ? "time" : "times"}` : ""].filter(Boolean).join(" · ");
    return (
      <article aria-label={name} style={{ ...surface, display: "grid", gap: "calc(var(--space) * 1.5)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: "var(--space)" }}>
          <span>{name}</span>
          <span style={{ ...label, fontSize: 12 }}>{text(routine.schedule, 60)}</span>
        </div>
        <ul aria-label="Days" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 4 }}>
          {WEEKDAY_KEYS.map((day, index) => {
            const active = days.has(day);
            return (
              <li key={day} aria-current={active ? "true" : undefined} style={{ display: "grid", placeItems: "center", height: 28, borderRadius: "var(--r1)", fontSize: 12, background: active ? "var(--acs)" : "var(--s2)", color: active ? "var(--ac)" : "var(--mu)" }}>
                {letters[index]}
              </li>
            );
          })}
        </ul>
        {footer ? <p style={{ ...label, fontSize: 12 }}>{footer}</p> : null}
      </article>
    );
  },
});
