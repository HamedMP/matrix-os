export type ComponentMeta = {
  component: string;
  whenNotToUse: { when: string; why: string; instead: string }[];
  limits?: {
    maxLabelChars?: number;
    maxPerView?: { prop: string; value: string; max: number };
  };
  aliases?: string[];
  replaces?: string[];
  allowedClasses?: string[];
  allowedStyles?: string[];
  example: string;
};
