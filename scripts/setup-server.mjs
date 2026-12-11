#!/usr/bin/env node
// Downloads the official vanilla Minecraft server jar for a given version from Mojang,
// verifies its SHA-1, and writes a server.properties tuned for the agent
// (offline mode, Easy difficulty, no spawn protection).
//
// Usage:
//   node scripts/setup-server.mjs [--version 26.1] [--dir ./server] [--seed <seed>] [--port 25565] [--accept-eula]
//
// You must read and accept the Minecraft EULA (https://aka.ms/MinecraftEULA) yourself.
// Passing --accept-eula writes eula=true on your behalf.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const v = args[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}

const version = String(flag('version', process.env.MC_VERSION || '26.1'));
const dir = path.resolve(String(flag('dir', './server')));
const seed = flag('seed', '');
const port = String(flag('port', process.env.MC_PORT || '25565'));
const acceptEula = flag('accept-eula', false) === true;

const MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return res.json();
}

async function main() {
  mkdirSync(dir, { recursive: true });
  console.log(`Fetching version manifest for Minecraft ${version}...`);
  const manifest = await getJson(MANIFEST);
  const entry = manifest.versions.find((v) => v.id === version);
  if (!entry) throw new Error(`Version ${version} not found in Mojang's manifest`);
  const meta = await getJson(entry.url);
  const server = meta.downloads?.server;
  if (!server) throw new Error(`Version ${version} has no server download`);
  const javaMajor = meta.javaVersion?.majorVersion;

  const jarPath = path.join(dir, 'server.jar');
  let needDownload = true;
  if (existsSync(jarPath)) {
    const sha = createHash('sha1').update(readFileSync(jarPath)).digest('hex');
    needDownload = sha !== server.sha1;
  }
  if (needDownload) {
    console.log(`Downloading server.jar (${(server.size / 1e6).toFixed(1)} MB)...`);
    const res = await fetch(server.url);
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const sha = createHash('sha1').update(buf).digest('hex');
    if (sha !== server.sha1) throw new Error(`SHA-1 mismatch: expected ${server.sha1}, got ${sha}`);
    writeFileSync(jarPath, buf);
    console.log('server.jar verified.');
  } else {
    console.log('server.jar already present and verified.');
  }

  const propsPath = path.join(dir, 'server.properties');
  const desired = {
    'online-mode': 'false',
    difficulty: 'easy',
    gamemode: 'survival',
    'spawn-protection': '0',
    'server-port': port,
    'level-seed': seed === true ? '' : String(seed),
    'view-distance': '8',
    'simulation-distance': '8',
    'max-players': '5',
    motd: 'LLM agent test server',
    pvp: 'true',
    'enable-command-block': 'false',
    'allow-flight': 'true', // pathfinding over edges can look like flying to the anti-cheat
  };
  const existing = existsSync(propsPath) ? readFileSync(propsPath, 'utf8') : '';
  const lines = existing.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
  const map = new Map(lines.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  for (const [k, v] of Object.entries(desired)) map.set(k, v);
  writeFileSync(propsPath, [...map].map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  console.log(`Wrote ${propsPath} (offline mode, easy, spawn-protection=0).`);

  const eulaPath = path.join(dir, 'eula.txt');
  if (acceptEula) {
    writeFileSync(eulaPath, '# Accepted via setup-server.mjs --accept-eula (https://aka.ms/MinecraftEULA)\neula=true\n');
    console.log('EULA accepted (eula=true).');
  } else if (!existsSync(eulaPath) || !readFileSync(eulaPath, 'utf8').includes('eula=true')) {
    console.log('NOTE: read https://aka.ms/MinecraftEULA, then re-run with --accept-eula (or set eula=true in eula.txt).');
  }

  // Java version check (java -version prints to stderr)
  const jv = spawnSync('java', ['-version'], { encoding: 'utf8' });
  const javaVersionText = `${jv.stderr ?? ''}${jv.stdout ?? ''}`;
  const m = /version "(\d+)/.exec(javaVersionText);
  const have = m ? Number(m[1]) : null;
  if (javaMajor && (have === null || have < javaMajor)) {
    console.log(`WARNING: Minecraft ${version} needs Java ${javaMajor}+; found ${have ?? 'no java on PATH'}.`);
  }
  console.log(`\nStart the server with:\n  cd ${path.relative(process.cwd(), dir) || '.'} && java -Xmx2G -jar server.jar nogui`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
