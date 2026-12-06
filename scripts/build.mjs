import { mkdir, rm } from 'node:fs/promises';
import { build as viteBuild } from 'vite';
import { build as esbuild } from 'esbuild';

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });

await viteBuild();

await esbuild({
  entryPoints: {
    plugin: 'src/plugin.ts',
    cli: 'src/cli.ts',
    'test-probes': 'src/probes.ts',
    'test-server': 'src/server.ts',
  },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  minify: true,
  sourcemap: false,
});

console.log('Build completed: dist/ui, dist/plugin.js, dist/cli.js');
