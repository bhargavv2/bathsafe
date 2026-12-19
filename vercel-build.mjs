import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const esbuildBin = path.join(
  repoRoot,
  'backend',
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild'
);

function run(cmd, args) {
  execFileSync(cmd, args, { cwd: repoRoot, stdio: 'inherit' });
}

run(npmBin, ['--prefix', 'frontend', 'ci', '--include=dev']);
run(npmBin, ['--prefix', 'frontend', 'run', 'build']);
run(npmBin, ['--prefix', 'backend', 'ci', '--include=dev']);
run(esbuildBin, [
  'api/vercel-entry.ts',
  '--bundle',
  '--minify',
  '--keep-names',
  '--platform=node',
  '--target=node22',
  '--format=esm',
  '--outfile=api/bundle.mjs',
  "--banner:js=import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
]);

// Mirror dist and api/bundle.mjs so Vercel succeeds whether Root Directory is '.' or 'frontend'
const frontendDist = path.join(repoRoot, 'frontend', 'dist');
const rootDist = path.join(repoRoot, 'dist');
fs.rmSync(rootDist, { recursive: true, force: true });
fs.cpSync(frontendDist, rootDist, { recursive: true });

const rootApiBundle = path.join(repoRoot, 'api', 'bundle.mjs');
const frontendApiBundle = path.join(repoRoot, 'frontend', 'api', 'bundle.mjs');
fs.mkdirSync(path.dirname(frontendApiBundle), { recursive: true });
fs.copyFileSync(rootApiBundle, frontendApiBundle);
