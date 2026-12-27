// Small stand-ins for what the app expects from Node.
export { Buffer } from 'buffer';
export const fileURLToPath = (url: string | URL): string => decodeURIComponent(new URL(url).pathname);
