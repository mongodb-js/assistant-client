/**
  Without this, `tsc` doesn't know the playground runs under Vite: `import.meta.env`
  doesn't exist on `ImportMeta` at all, so backend.ts's `import.meta.env.VITE_PLAYGROUND_BACKEND`
  fails to typecheck. Vite's own `ImportMetaEnv` already has a `[key: string]: any`
  index signature, so no extra per-variable typing is needed here.
 */
/// <reference types="vite/client" />
