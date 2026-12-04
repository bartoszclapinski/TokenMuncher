// The CPU check of scripts/dist.mjs (scripts/dist-lib.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { peArch, wrongArch, nativeFiles, missingNative } = require('../scripts/dist-lib');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-pe-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// Minimal PE file: "MZ", e_lfanew at 0x3c, then "PE\0\0" and the machine type.
function pe(name, machine) {
  const b = Buffer.alloc(0x100);
  b.write('MZ', 0, 'latin1');
  b.writeUInt32LE(0x80, 0x3c);
  b.write('PE\0\0', 0x80, 'latin1');
  b.writeUInt16LE(machine, 0x84);
  const f = path.join(dir, name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, b);
  return f;
}

test('peArch reads x64, arm64 and ia32 from the PE header', () => {
  assert.equal(peArch(pe('a.exe', 0x8664)), 'x64');
  assert.equal(peArch(pe('b.exe', 0xaa64)), 'arm64');
  assert.equal(peArch(pe('c.exe', 0x14c)), 'ia32');
  assert.equal(peArch(pe('d.exe', 0x1234)), 'unknown');
  const zeros = path.join(dir, 'zeros.bin');
  fs.writeFileSync(zeros, Buffer.alloc(0x100));
  assert.throws(() => peArch(zeros), /not a PE file/);
  const tiny = path.join(dir, 'tiny.bin');
  fs.writeFileSync(tiny, 'MZ');
  assert.throws(() => peArch(tiny), /not a PE file/, 'short file');
});

test('wrongArch checks exe, dll and .node, skipping elevate.exe and the uninstaller', () => {
  const app = path.join(dir, 'app');
  pe('app/TokenMuncher.exe', 0xaa64);
  pe('app/ffmpeg.dll', 0x8664);                      // wrong
  pe('app/resources/x/better_sqlite3.node', 0xaa64);
  pe('app/resources/elevate.exe', 0x14c);             // skipped
  pe('app/Uninstall TokenMuncher.exe', 0x14c);        // skipped
  fs.writeFileSync(path.join(app, 'notes.txt'), 'x');
  const r = wrongArch(app, 'arm64');
  assert.equal(r.checked, 3);
  assert.deepEqual(r.bad, [`ffmpeg.dll: x64`]);
});

test('missingNative names better_sqlite3.node when it is not in app.asar.unpacked', () => {
  const app = path.join(dir, 'packed');
  fs.mkdirSync(path.join(app, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(app, 'resources', 'app.asar'), 'asar');
  const bs3 = 'resources/app.asar.unpacked/node_modules/better-sqlite3';
  assert.deepEqual(missingNative(app, 'x64'), [`${bs3}/build/Release/better_sqlite3.node or ${bs3}/prebuilds/win32-x64.node`],
    'nothing unpacked: the v0.18.3 build');
  assert.deepEqual(nativeFiles('arm64'), [[`${bs3}/build/Release/better_sqlite3.node`, `${bs3}/prebuilds/win32-arm64.node`]]);
  for (const [arch, machine] of [['x64', 0x8664], ['arm64', 0xaa64]]) {
    // the single-file prebuild better-sqlite3 ships, which electron-builder packs
    pe(`pre-${arch}/${bs3}/prebuilds/win32-${arch}.node`, machine);
    const a = path.join(dir, `pre-${arch}`);
    assert.deepEqual(missingNative(a, arch), [], arch);
    assert.deepEqual(wrongArch(a, arch).bad, [], arch);
    assert.equal(missingNative(a, arch === 'x64' ? 'arm64' : 'x64').length, 1, `${arch}: the other CPU's prebuild is not enough`);
    // a compiled build/Release binary counts too
    pe(`built-${arch}/${bs3}/build/Release/better_sqlite3.node`, machine);
    assert.deepEqual(missingNative(path.join(dir, `built-${arch}`), arch), [], arch);
  }
});
