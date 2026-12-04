// The CPU check of scripts/dist.mjs (scripts/dist-lib.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { NATIVE, peArch, wrongArch, missingNative, stageNative } = require('../scripts/dist-lib');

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
  assert.deepEqual(missingNative(app), NATIVE, 'nothing unpacked: the v0.18.3 build');
  assert.ok(NATIVE.includes('resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/better_sqlite3.node'));
  for (const [arch, machine] of [['x64', 0x8664], ['arm64', 0xaa64]]) {
    for (const f of NATIVE) pe(`packed-${arch}/${f}`, machine);
    const a = path.join(dir, `packed-${arch}`);
    assert.deepEqual(missingNative(a), [], arch);
    assert.deepEqual(wrongArch(a, arch).bad, [], arch);
  }
});

test('stageNative copies the prebuild for the CPU into build/Release and restore() undoes it', () => {
  const mod = path.join(dir, 'bs3');
  const target = path.join(mod, 'build', 'Release', 'better_sqlite3.node');
  pe('bs3/prebuilds/win32-arm64/better-sqlite3.node', 0xaa64);
  pe('bs3/prebuilds/win32-x64/better-sqlite3.node', 0x8664);

  // nothing built (electron-builder took a prebuild): copied, then removed again
  let s = stageNative(mod, 'arm64');
  assert.ok(s.staged);
  assert.equal(peArch(target), 'arm64');
  s.restore();
  assert.equal(fs.existsSync(target), false);

  // built for this machine (x64): the arm64 build gets the prebuild, then x64 is back
  pe('bs3/build/Release/better_sqlite3.node', 0x8664);
  s = stageNative(mod, 'arm64');
  assert.equal(peArch(target), 'arm64');
  s.restore();
  assert.equal(peArch(target), 'x64', 'the original is back for npm start');
  s = stageNative(mod, 'x64');
  assert.equal(s.staged, null, 'already right: left alone');
  assert.equal(peArch(target), 'x64');

  // no prebuild for the CPU: left to electron-builder; missingNative catches a miss
  assert.equal(stageNative(path.join(dir, 'empty-mod'), 'x64').staged, null);
});
