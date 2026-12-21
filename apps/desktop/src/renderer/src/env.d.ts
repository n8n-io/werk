import type {N8nWerkApi} from '@n8n-werk/protocol/host-api/ipc';

declare global {
  interface Window {
    n8nWerk: N8nWerkApi;
    /** @deprecated Use `window.n8nWerk`. */
    n8nLoop?: N8nWerkApi;
  }
}
