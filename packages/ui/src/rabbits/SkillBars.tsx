import { useEffect, useState } from "react";
import type { RabbitSkill } from "@matrix-os/contracts/rabbits";
import { LoadError } from "./LoadError.js";
import type { RabbitsClient } from "./rabbits-client.js";

/** R.2 Skills: bars fill only from measured results; zero evidence reads "No measured results yet". */
export function SkillBars({ client, rabbitId }: { client: RabbitsClient; rabbitId: string }) {
  const [skills, setSkills] = useState<RabbitSkill[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    client.skills(rabbitId).then(
      (list) => { if (!cancelled) setSkills(list); },
      (error: unknown) => {
        console.warn("[rabbits] skills unavailable", error instanceof Error ? error.name : "UnknownError");
        if (!cancelled) setFailed(true);
      },
    );
    return () => { cancelled = true; };
  }, [client, rabbitId, attempt]);
  if (failed) return <LoadError message="Skills couldn't load." onRetry={() => setAttempt((value) => value + 1)} />;
  if (skills === null) return null;
  if (skills.length === 0 || skills.every((skill) => skill.points === 0)) {
    return <p className="matrix-rabbit-empty-line">Level 1 · No measured results yet</p>;
  }
  return (
    <ul className="matrix-rabbit-skills">
      {skills.map((skill) => (
        <li key={skill.area}>
          <div className="matrix-rabbit-skill-head"><span>{skill.area}</span><span className="matrix-rabbit-pill">Level {skill.level}</span></div>
          <meter className="matrix-rabbit-sr-only" aria-label={`${skill.area} level ${skill.level}`} min={0} max={1} value={skill.progress}
            aria-valuetext={skill.points === 0 ? `Level ${skill.level}, no measured results yet` : `Level ${skill.level}, ${Math.round(skill.progress * 100)}% to the next level`} />
          <span className="matrix-rabbit-needs-track" aria-hidden="true"><span className="matrix-rabbit-needs-fill" style={{ width: `${skill.points === 0 ? 0 : Math.round(skill.progress * 100)}%` }} /></span>
          <span className="matrix-rabbit-caption">{skill.points === 0 ? "No measured results yet" : skill.caption ?? `${skill.points} points from measured results`}</span>
        </li>
      ))}
    </ul>
  );
}
