# Architecture

```
apps/desktop (Electron main + preload)      apps/web (renderer, also served as the web app)
        │ window.matrixDesktop                     │
        └──────────────► loads ◄───────────────────┘
                                                   │ MatrixClient (port)
                                     ┌─────────────┴─────────────┐
                          @mos/client/simulated          real adapter (later)
                          fake world for UI work         matrix-core over local socket,
                                                         SSH, direct TLS or relay
```

- **One renderer.** Web and Electron run the same `apps/web` build. Electron adds a frame, a preload
  bridge and native features behind typed methods.
- **One port.** Screens read and act only through `MatrixClient`. The simulated adapter and the real
  one implement the same type, so a screen built on fake data works unchanged on real computers.
- **One vocabulary.** Nouns and ids (`Computer`, `Session`, `Project`, `Space`, `AiAccount`) live in
  `@mos/contracts` as Zod schemas. Ids are branded strings with a prefix (`cmp_`, `ses_`, ...).
- **Later:** matrix-core (Rust) runs on every computer and owns sessions, terminals and local
  storage; the gateway and Matrix Cloud are optional brokers. See the 2.0 plan for the protocol.
