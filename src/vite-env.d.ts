/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_FOOTBALL_API_URL?: string;
}

interface Window {
  yknAdRedirect?: (forceRedirect?: boolean) => boolean;
  yknAdCanRedirect?: () => boolean;
}
