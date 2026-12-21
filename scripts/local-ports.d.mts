export function resolveLocalPorts(env?: Record<string, string | undefined>, options?: { forPlaywright?: boolean }): {
  webPort: number;
  workerPort: number;
  inspectorPort: number;
  previewPort: number;
  authOrigin: string;
  workerOrigin: string;
  previewOrigin: string;
  persistTo: string;
};
