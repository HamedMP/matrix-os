export type ComputerColor = "violet" | "brown" | "pink" | "yellow" | "cyan" | "lime" | "fuchsia" | "slate";
export type ComputerIcon = "cloud" | "laptop" | "server" | "monitor" | "cpu" | "hard-drive" | "box" | "globe"
  | "rabbit" | "brain" | "zap" | "flame" | "house" | "building-2" | "package" | "terminal";

export interface ComputerIdentity {
  emoji: string;
  color: ComputerColor;
  icon?: ComputerIcon;
}
