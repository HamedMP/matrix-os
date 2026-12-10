import { useId, type ReactNode } from "react";

/** One Figma 3g.13 Appearance section: title, optional detail line and header action, then its content. */
export function AppearanceSection({ title, detail, action, children }: {
  title: string; detail?: string; action?: ReactNode; children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="mx-appearance__section">
      <header className="mx-appearance__head">
        <div>
          <h3 id={titleId}>{title}</h3>
          {detail ? <p>{detail}</p> : null}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}
