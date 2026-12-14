import type { ComponentMeta } from "../meta";

export const storeCategoryMeta = {
  component: "StoreCategory",
  whenNotToUse: [{ when: "A selected filter chip", why: "Category tiles are browse actions.", instead: "<Select>" }],
  allowedClasses: [],
  allowedStyles: [],
  example: '<StoreCategory label="Work" icon={<BriefcaseBusiness />} onClick={filterWork} />',
} satisfies ComponentMeta;
