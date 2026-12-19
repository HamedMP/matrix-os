# Whiteboard contracts

- Inserting an image creates one undoable element at the active board location. Canceling a picker or rejecting a file leaves the scene unchanged.
- A successful save identifies the revision it committed. A stale writer receives a conflict and retains its draft. An asset read resolves through the same owner or board authority as its scene.
- A portable board includes its referenced assets. An import with unsupported or missing data reports the problem before replacing existing work.
- A board share is authorized for the exact board. Revocation applies to subsequent reads, writes, and event delivery.
