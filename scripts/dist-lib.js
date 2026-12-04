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
// app folder (release/win-unpacked), for an `arch` build. Each entry lists the
// files the module loads, any one of which is enough: better-sqlite3's
// lib/binding.js takes build/Release/better_sqlite3.node (compiled) if present,
// else prebuilds/<platform>-<arch>.node. Without either the Cursor source fails
// with "Cannot find module …better_sqlite3.node" (v0.18.3).
function nativeFiles(arch) {
  const bs3 = 'resources/app.asar.unpacked/node_modules/better-sqlite3';
  return [[`${bs3}/build/Release/better_sqlite3.node`, `${bs3}/prebuilds/win32-${arch}.node`]];
}

// The native modules missing from an unpacked app folder, one line each
// ("a or b", relative paths).
function missingNative(dir, arch) {
  return nativeFiles(arch)
    .filter(any => !any.some(f => fs.existsSync(path.join(dir, ...f.split('/')))))
    .map(any => any.join(' or '));
}

module.exports = { ARCHES, peArch, wrongArch, nativeFiles, missingNative };
