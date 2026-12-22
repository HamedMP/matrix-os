import { codex01774ServerDigests } from "../codex-01774/server-protocol-digests.js";

// Historical payload fields superseded by later releases. Verification restores
// these after spreading the latest production contract.
export const codex0172ServerDigests = {
  ...codex01774ServerDigests,
  "mcpServer/elicitation/request": "62f54dddd212962a5658c2ffe6009edcbead3a9c6890fd8f2b313a6b155ef2d8",
  "item/started": "1cf755b3b0248c131b3cce5356815d36693f883465cc466732e37545c7176f6d",
  "item/completed": "eb0ef6d56c7b04e2bc7965790427397d7968475fb05dcc5cbd623028f6ab845e",
  "turn/completed": "89bf8943994c4d1313dc0e6d17d4f4c47056257d136d1c3e6ca8bbbc97268276",
  "item/tool/call": "931064a4a120a47dc72bfcefa4c1ce3edb737b7faaf99a317bb4a6bc82dade19",
};
