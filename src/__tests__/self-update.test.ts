import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { checkDashboardUpdate, installUpdate, UpdateRolledBack } from '../utils/self-update';

vi.mock('node:child_process', () => ({ execFile: vi.fn(), spawn: vi.fn() }));

describe('self update', () => {
  const argv = process.argv[1];
  let root: string, pkg: string, broken: string | undefined;
  const installs: string[][] = [];
  const setVersion = (version: string) => writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'kdm-cli', version }));
  let current = '';

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'kdm-update-')));
    pkg = join(root, 'kdm-cli');
    mkdirSync(join(pkg, 'bin'), { recursive: true });
    writeFileSync(join(pkg, 'bin', 'kdm.js'), '');
    process.argv[1] = join(pkg, 'bin', 'kdm.js');
    setVersion(current = '1.0.0');
    broken = undefined;
    installs.length = 0;
    vi.mocked(execFile).mockReset();
    vi.mocked(execFile).mockImplementation(((_: string, args: string[], __: object, done: Function) => {
      if (args.includes('root')) return done(null, { stdout: root + '\n' });
      if (args.includes('install')) {
        installs.push(args);
        setVersion(current = args.find(a => a.startsWith('kdm-cli@'))!.slice(8));
        return done(null, { stdout: '' });
      }
      return current === broken ? done(new Error('crash')) : done(null, { stdout: current + '\n' });
    }) as never);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ name: 'kdm-cli', version: '1.1.0' }) })));
  });
  afterEach(() => {
    process.argv[1] = argv;
    vi.unstubAllGlobals();
    rmSync(root, { recursive: true, force: true });
  });
  const lock = () => join(root, '.kdm-cli-update.lock');

  it('installs the exact version without scripts and releases the lock', async () => {
    expect(await installUpdate('1.1.0')).toBe(join(pkg, 'bin', 'kdm.js'));
    expect(installs).toHaveLength(1);
    expect(installs[0]).toEqual(expect.arrayContaining(['kdm-cli@1.1.0', '--ignore-scripts', '--engine-strict']));
    expect(existsSync(lock())).toBe(false);
  });

  it('restores the previous version when the new one does not start', async () => {
    broken = '1.1.0';
    await expect(installUpdate('1.1.0')).rejects.toBeInstanceOf(UpdateRolledBack);
    expect(current).toBe('1.0.0');
    expect(existsSync(lock())).toBe(false);
  });

  it('never downgrades a copy that is already newer', async () => {
    setVersion(current = '1.2.0');
    await installUpdate('1.1.0');
    expect(installs).toHaveLength(0);
  });

  it('refuses a second update and leaves its lock alone', async () => {
    writeFileSync(lock(), '');
    await expect(installUpdate('1.1.0')).rejects.toMatchObject({ code: 'EEXIST', path: lock() });
    expect(installs).toHaveLength(0);
    expect(existsSync(lock())).toBe(true);
  });

  it.each(['1.1.0; rm -rf /', 'latest', '--global', '1.1.0-beta.1'])('refuses the version %s', async version => {
    await expect(installUpdate(version)).rejects.toThrow(/Invalid/);
    expect(execFile).not.toHaveBeenCalledWith(expect.anything(), expect.arrayContaining(['install']), expect.anything(), expect.anything());
  });

  it.each(['checkout', 'link'])('offers no installation for a %s', async kind => {
    if (kind === 'checkout') process.argv[1] = join(root, 'kdm.js');
    else { rmSync(pkg, { recursive: true }); mkdirSync(join(root, 'src')); symlinkSync(join(root, 'src'), pkg); }
    if (kind === 'checkout') writeFileSync(process.argv[1], '');
    expect(await checkDashboardUpdate('1.0.0', new AbortController().signal)).toEqual({ version: '1.1.0', canInstall: false });
    await expect(installUpdate('1.1.0')).rejects.toThrow(/outside the global/);
  });
});
