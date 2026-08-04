import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Pin tracing to this folder so a stray lockfile higher up the tree does not
  // get picked as the workspace root.
  outputFileTracingRoot: projectRoot,
};

export default nextConfig;
