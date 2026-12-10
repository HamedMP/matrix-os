import { organizationInitials } from "@matrix-os/ui/settings";

export { organizationInitials as initialsForOrganization };

export function OrganizationMark({ name, size = 28 }: { name: string; size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="flex shrink-0 items-center justify-center rounded-[7px] font-medium tracking-[-0.02em]"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(10, Math.round(size * 0.5)),
        background: "#718f55",
        color: "#fff",
      }}
    >
      {organizationInitials(name)}
    </span>
  );
}
