import { defineConfig } from 'tsup';

/** Bundles the `kdm web` browser app into dist/web. It ships inside the npm package. */
export default defineConfig({
  entry: { app: 'src/web/main.tsx', style: 'src/web/style.css' },
  outDir: 'dist/web',
  publicDir: 'src/web/public',
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  // Everything the page needs is bundled, so it also works offline.
  noExternal: [/.*/],
  loader: { '.woff2': 'file' },
  esbuildOptions(options) {
    options.assetNames = '[name]';
  },
  define: { 'process.env.NODE_ENV': '"production"' },
});
