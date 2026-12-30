import type { ComponentPropsWithRef, ReactNode } from "react";
import { cn } from "./cn.js";

export interface InputProps extends ComponentPropsWithRef<"input"> {
  label?: ReactNode;
  error?: string;
  /** "studio": the Figma 03 Input `3030:163` (default, focus, error, disabled). */
  tone?: "studio";
}

const inputStyle: React.CSSProperties = {
  width: "100%",
  padding: "8px 12px",
  background: "var(--matrix-card)",
  color: "var(--matrix-fg)",
  border: "1px solid var(--matrix-input)",
  borderRadius: "var(--matrix-radius-md)",
  fontSize: "0.875rem",
  fontFamily: "var(--matrix-font-sans)",
  transition: "border-color 0.15s ease-out, box-shadow 0.15s ease-out",
  outline: "none",
};

const labelStyle: React.CSSProperties = {
  display: "block",
  marginBottom: "4px",
  fontSize: "0.875rem",
  fontWeight: 500,
  color: "var(--matrix-fg)",
};

const errorStyle: React.CSSProperties = {
  marginTop: "4px",
  fontSize: "0.8125rem",
  color: "var(--matrix-destructive)",
};

export function Input({ label, error, className, style, id, tone, ...rest }: InputProps) {
  const inputId = id || (typeof label === "string" ? label.toLowerCase().replace(/\s+/g, "-") : undefined);
  if (tone === "studio") return <StudioInput inputId={inputId} label={label} error={error} className={className} style={style} {...rest} />;

  return (
    <div className={cn("matrix-input-wrapper", className)}>
      {label && (
        <label htmlFor={inputId} style={labelStyle}>
          {label}
        </label>
      )}
      <input
        id={inputId}
        className="matrix-input"
        style={{
          ...inputStyle,
          ...(error ? { borderColor: "var(--matrix-destructive)" } : {}),
          ...style,
        }}
        aria-invalid={error ? true : undefined}
        aria-describedby={error && inputId ? `${inputId}-error` : undefined}
        {...rest}
      />
      {error && (
        <p
          id={inputId ? `${inputId}-error` : undefined}
          style={errorStyle}
          role="alert"
        >
          {error}
        </p>
      )}
    </div>
  );
}

function StudioInput({ inputId, label, error, className, ...rest }: Omit<InputProps, "tone" | "id"> & { inputId: string | undefined }) {
  const errorId = error && inputId ? `${inputId}-error` : undefined;
  return (
    <div className={className}>
      {label ? <label htmlFor={inputId} className="st-field-label">{label}</label> : null}
      <input id={inputId} className="st-input" aria-invalid={error ? true : undefined} aria-describedby={errorId} {...rest} />
      {error ? <p id={errorId} className="st-field-error" role="alert">{error}</p> : null}
    </div>
  );
}
