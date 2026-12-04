// Helpers for scripts/dist.mjs: which CPU a Windows binary is built for, the
// check that a packaged app holds only binaries for its installer's CPU, and
// the check that its native modules are there, unpacked from app.asar.
const fs = require('fs');
const path = require('path');

const ARCHES = ['x64', 'arm64'];
const MACHINE = { 0x8664: 'x64', 0xaa64: 'arm64', 0x14c: 'ia32' };

// CPU of a Windows PE file (exe, dll, .node), from its header only.
function peArch(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const dos = Buffer.alloc(0x40);
    if (fs.readSync(fd, dos, 0, 0x40, 0) < 0x40 || dos.toString('latin1', 0, 2) !== 'MZ') throw new Error(`${file}: not a PE file`);
    const at = dos.readUInt32LE(0x3c);
    const nt = Buffer.alloc(6);
    if (fs.readSync(fd, nt, 0, 6, at) < 6 || nt.toString('latin1', 0, 4) !== 'PE\0\0') throw new Error(`${file}: not a PE file`);
    return MACHINE[nt.readUInt16LE(4)] || 'unknown';
  } finally { fs.closeSync(fd); }
}

// Every .exe, .dll and .node under dir that isn't built for `arch`, as
// "relative/path: cpu" lines; also how many were checked.
// elevate.exe: electron-builder's 32-bit helper for admin rights, the same in
// every build (runs emulated on ARM); this per-user app never uses it.
// "Uninstall …" is the installer's own (x86) uninstaller.
function wrongArch(dir, arch, root = dir) {
  const bad = [];
  let checked = 0;
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(exe|dll|node)$/i.test(e.name) && !/^Uninstall /.test(e.name) && e.name !== 'elevate.exe') {
        checked++;
        const a = peArch(p);
        if (a !== arch) bad.push(`${path.relative(root, p)}: ${a}`);
      }
    }
  };
  walk(dir);
  return { bad, checked };
}

// Native modules the packaged app must carry outside app.asar (Electron can
// only load a .node file from a real file on disk), relative to the unpacked
// app folder (release/win-unpacked). Without better_sqlite3.node the Cursor
// source fails with "Cannot find module …better_sqlite3.node" (v0.18.3).
const NATIVE = [
  'resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/better_sqlite3.node'
];

// The NATIVE files missing from an unpacked app folder (relative paths).
function missingNative(dir) {
  return NATIVE.filter(f => !fs.existsSync(path.join(dir, ...f.split('/'))));
}

// Makes sure node_modules/better-sqlite3 has build/Release/better_sqlite3.node
// for `arch` before electron-builder packs it. better-sqlite3 ships prebuilt
// N-API binaries in prebuilds/<platform>-<arch>; when electron-builder sees
// them it uses them instead of compiling, so build/Release may never be made,
// and prebuilds/ itself is left out of the package (electron-builder.config.js).
// Here the right prebuild is copied into build/Release when that holds no
// binary for `arch`. Returns { staged, restore }: restore() puts back what was
// there before (or removes the copy), so `npm start` keeps its own binary.
function stageNative(moduleDir, arch, platform = 'win32') {
  const target = path.join(moduleDir, 'build', 'Release', 'better_sqlite3.node');
  const nothing = { staged: null, restore() {} };
  let current = null;
  if (fs.existsSync(target)) { try { current = peArch(target); } catch { current = 'unknown'; } }
  if (current === arch) return nothing;
  const dir = path.join(moduleDir, 'prebuilds', `${platform}-${arch}`);
  const from = fs.existsSync(dir) && fs.readdirSync(dir).filter(f => f.endsWith('.node')).sort()[0];
  if (!from) return nothing; // electron-builder has to compile it; the check after the build tells
  const backup = current ? fs.readFileSync(target) : null;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(dir, from), target);
  return {
    staged: path.join(dir, from),
    restore() { if (backup) fs.writeFileSync(target, backup); else fs.rmSync(target, { force: true }); }
  };
}

module.exports = { ARCHES, NATIVE, peArch, wrongArch, missingNative, stageNative };
