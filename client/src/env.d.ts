/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_GITHUB_TOKEN: string
  readonly VITE_GITHUB_ENTERPRISE_NAME: string
  /** Optional absolute API origin, e.g. http://mars.lan:4000. Defaults to the page origin. */
  readonly VITE_API_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}