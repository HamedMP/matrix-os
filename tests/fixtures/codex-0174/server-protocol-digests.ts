import { codex01774ServerDigests } from "../codex-01774/server-protocol-digests.js";

// Historical payload digests shared by the 0.174.0 and 0.175.0 schemas.
export const codex0174ServerDigests = {
  ...codex01774ServerDigests,
  "mcpServer/elicitation/request": "62f54dddd212962a5658c2ffe6009edcbead3a9c6890fd8f2b313a6b155ef2d8",
  "item/started": "6f4e6fbff10ad566053f0212d726359f3d1f36462cc7b0faf35911c6b8e9e81d",
  "item/completed": "7db7846d0cecc8b4d32f4e74b61c4c86659f31151a5c84af8b8f8ff0668670ee",
  "turn/completed": "5f96bb56be38b8799b0428a2cbbf4da77bf2303e2bffb6dc5604fde31a4c0014"
};
