/// <reference types="vite/client" />

interface ImportMetaEnv {
  // Set only on staging builds: the commit being deployed.
  readonly VITE_COMMIT_SHA?: string
}

declare module '*.svg' {
  const src: string
  export default src
}
