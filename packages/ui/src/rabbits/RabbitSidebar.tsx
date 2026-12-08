import type { RabbitSummary } from "@matrix-os/contracts/rabbits";
import { RabbitAvatar } from "./RabbitAvatar.js";
import { RabbitStatusDot } from "./RabbitStatePill.js";
import { RABBIT_STATE_LABEL, formatRabbitToday, rabbitRoleLine } from "./rabbit-format.js";
import { avatarStatusFor } from "./rabbit-presentation.js";

/** R.1 sidebar pane: Your rabbits, Org rabbits (Wave 3) and Templates. */
export function RabbitSidebar({ rabbits, currentId, onOpen, onNewRabbit, onHatchByChat }: {
  rabbits: readonly RabbitSummary[];
  currentId?: string;
  onOpen?: (rabbit: RabbitSummary) => void;
  onNewRabbit?: () => void;
  onHatchByChat?: () => void;
}) {
  const personal = rabbits.filter((rabbit) => rabbit.scope === "personal");
  const org = rabbits.filter((rabbit) => rabbit.scope === "org");
  const row = (rabbit: RabbitSummary) => (
    <li key={rabbit.rabbitId}>
      <button type="button" className="matrix-rabbit-row" aria-current={rabbit.rabbitId === currentId ? "page" : undefined}
        aria-label={`${rabbit.name}, ${RABBIT_STATE_LABEL[rabbit.status.state]}`} onClick={() => onOpen?.(rabbit)} disabled={!onOpen}>
        <RabbitAvatar look={rabbit.look} status={avatarStatusFor(rabbit.status.state)} size={26} />
        <span className="matrix-rabbit-row-copy">
          <span className="matrix-rabbit-row-name">{rabbit.name}<RabbitStatusDot status={rabbit.status} /></span>
          <span className="matrix-rabbit-row-role">{rabbit.isMatrixRabbit ? `${rabbit.career} · everywhere` : rabbitRoleLine(rabbit)}</span>
        </span>
        <span className="matrix-rabbit-row-cost">{formatRabbitToday(rabbit.today)}</span>
      </button>
    </li>
  );
  return (
    <nav className="matrix-rabbits-sidebar" aria-label="Rabbits">
      {onNewRabbit ? <div className="matrix-rabbits-new">
        <button type="button" onClick={onNewRabbit}>New rabbit</button>
        {onHatchByChat ? <button type="button" className="matrix-rabbits-new-chat" onClick={onHatchByChat}>hatch by chat</button> : null}
      </div> : null}
      <h2 className="matrix-rabbits-sidebar-heading">Your rabbits</h2>
      <ul>{personal.map(row)}</ul>
      {org.length ? <><h2 className="matrix-rabbits-sidebar-heading">Org rabbits</h2><ul>{org.map(row)}</ul></> : null}
    </nav>
  );
}
