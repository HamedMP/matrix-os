import { STUDIO_COMPUTER_ICONS } from "../studio/icon-map.js";
import type { FilesComputer } from "./files-provider";

const KIND = { cloud: "matrix", this_mac: "local", ssh: "ssh" } as const;
const META: Partial<Record<FilesComputer["kind"], string>> = { this_mac: "local", ssh: "ssh" };
const CONNECTION = { online: "connected", connecting: "reconnecting", offline: "offline" } as const;

/**
 * The Files page's Computers list in Studio's sidebar (Hamed 2026-12-13): the same rows as Studio's own Computers
 * section (kind tile, online dot, local/ssh label), not a menu. Choosing a computer lists its home folder.
 */
export function FilesStudioComputers({ computers, currentId, onSelect }: {
  computers: readonly FilesComputer[];
  currentId: string;
  onSelect: (computerId: string) => void;
}) {
  return (
    <section className="st-v1-section" data-section="computers" aria-label="Computers">
      <div className="st-v1-section-header">
        <span className="st-files-section-title">Computers</span>
        <span className="st-v1-section-line" />
      </div>
      <ul>
        {computers.map((computer) => {
          const kind = KIND[computer.kind];
          const Icon = STUDIO_COMPUTER_ICONS[kind];
          const selected = computer.id === currentId;
          return (
            <li key={computer.id}>
              <div className="st-v1-scope-wrap" data-selected={selected}>
                <span className="st-v1-disclosure" />
                <button type="button" className="st-row st-v1-scope" aria-pressed={selected} aria-label={`${computer.name}, ${computer.status}`}
                  data-files-computer={computer.id} onClick={() => onSelect(computer.id)}>
                  <span className="st-v1-computer-mark" data-kind={kind}><Icon aria-hidden /></span>
                  <span className="st-v1-scope-name">{computer.name}</span>
                  <span aria-hidden className="st-v1-online" data-connection={CONNECTION[computer.status]} />
                  {META[computer.kind] ? <span className="st-v1-meta">{META[computer.kind]}</span> : null}
                  <span className="st-v1-scope-spacer" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
