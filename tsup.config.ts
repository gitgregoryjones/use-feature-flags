import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: { entry: 'src/index.ts', resolve: true },
  sourcemap: true,
  clean: true,
  target: 'es2019',
  platform: 'browser',
  external: ['react'],
  treeshake: true,
  tsconfig: 'tsconfig.json',
  // Preserve the client boundary in both published formats for Next.js App Router.
  banner: { js: "'use client';" },
});
