'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { PassThrough, Writable } = require('stream');
const { installPilcrow, runCommand, confirmUvInstall } = require('../lib/install-pilcrow');

// A stream that reports itself as a terminal, or as a pipe when `isTTY` is false.
const terminalStream = (isTTY = true) => Object.assign(new PassThrough(), { isTTY });

// The exit code installPilcrow and runCommand attach to their errors.
const exitCodeOf = (error) => (error instanceof Error && 'exitCode' in error ? error.exitCode : undefined);

/**
 * @param {object} [options]
 * @param {string} [options.platform]
 * @param {'path' | 'managed' | 'missing'} [options.available] where uv is found, if anywhere
 * @param {string} [options.failure] the step that fails, if any
 * @param {(command: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => void} [options.onBootstrap]
 *   called with the uv installer's command line
 */
function fixture({ platform = 'linux', available = 'path', failure = '', onBootstrap } = {}) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const home = windows ? "C:\\Users\\Test O'Name" : "/home/Test O'Name";
  const bin = paths.join(home, '.local', 'bin');
  const calls = [];
  let output = '';
  let bootstrapped = false;
  let installerFile;
  const deps = {
    platform, home,
    env: { PATH: bin },
    stdout: new Writable({ write(chunk, _encoding, done) { output += chunk; done(); } }),
    confirm: async () => { calls.push({ confirmation: true }); return true; },
    fetchImpl: async (url) => {
      calls.push({ url });
      return { ok: failure !== 'download', status: 503, text: async () => '# official installer fixture' };
    },
    run: async (command, args, options) => {
      calls.push({ command, args, options });
      if (command === 'sh' || command === 'powershell.exe') {
        installerFile = args.at(-1);
        assert.strictEqual(fs.readFileSync(installerFile, 'utf8'), '# official installer fixture');
        if (onBootstrap) onBootstrap(command, args, options);
        if (failure === 'bootstrap') throw Object.assign(new Error('bootstrap failed'), { exitCode: 7 });
        bootstrapped = true;
      } else if (args.includes('install')) {
        if (failure === 'install') throw Object.assign(new Error('PyPI unavailable'), { exitCode: 2 });
      } else if (args.includes('dir')) {
        return { stdout: failure === 'directory' ? '' : bin + '\n', stderr: '' };
      } else if (command.endsWith(windows ? 'pilcrow.exe' : 'pilcrow')) {
        if (failure === 'verify') throw new Error('broken executable');
        return { stdout: '0.1.1\n', stderr: '' };
      } else if (args[0] === '--version') {
        if (failure === 'permission') throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
        const found = command === 'uv' ? available === 'path' : available === 'managed' || bootstrapped;
        if (!found) throw Object.assign(new Error('not found'), { code: 'ENOENT' });
        return { stdout: 'uv 0.13.7\n', stderr: '' };
      } else throw new Error(`Unexpected command ${command}`);
      return { stdout: '', stderr: '' };
    }
  };
  return { deps, calls, bin, output: () => output, installerFile: () => installerFile };
}

test('Pilcrow uses existing uv, installs the PyPI package, and verifies its actual executable', async () => {
  const f = fixture();
  await installPilcrow({}, f.deps);
  assert.deepStrictEqual(f.calls.find((call) => call.args?.includes('install')).args, [
    '--no-config', 'tool', 'install', '--python', '3.12', '--default-index', 'https://pypi.org/simple', 'pilcrow-docx'
  ]);
  assert.strictEqual(f.calls.at(-1).command, path.posix.join(f.bin, 'pilcrow'));
  assert.match(f.output(), /Pilcrow 0\.1\.1 is installed/);
  assert.doesNotMatch(f.output(), /Add this directory/);
  assert.ok(!f.calls.some((call) => call.url));
  assert.ok(!f.calls.some((call) => call.confirmation));
  await installPilcrow({}, f.deps);
  assert.ok(!f.calls.some((call) => call.args?.includes('--upgrade')));
});

test('Pilcrow only requests upgrades explicitly and explains a missing PATH entry', async () => {
  const f = fixture({ available: 'managed' });
  f.deps.env.PATH = '/somewhere/else';
  await installPilcrow({ upgrade: true }, f.deps);
  const install = f.calls.find((call) => call.args?.includes('install'));
  assert.ok(install.command.endsWith('/otekin/uv/uv'));
  assert.ok(install.args.includes('--upgrade'));
  assert.match(f.output(), /Add this directory to PATH/);
  assert.ok(f.output().includes(f.bin));
  assert.ok(!f.calls.some((call) => call.url));
});

test('Pilcrow bootstraps uv on Linux, macOS, and Windows without interpolating paths into a shell', async () => {
  for (const platform of ['linux', 'darwin', 'win32']) {
    const f = fixture({ platform, available: 'missing', onBootstrap: (command, args, options) => {
      assert.ok(options.env.UV_UNMANAGED_INSTALL.endsWith(platform === 'win32' ? '\\otekin\\uv' : '/otekin/uv'));
      if (platform === 'darwin') assert.match(options.env.UV_UNMANAGED_INSTALL, /Library\/Application Support/);
      assert.ok(options.env.UV_UNMANAGED_INSTALL.includes("Test O'Name"));
      assert.strictEqual(command, platform === 'win32' ? 'powershell.exe' : 'sh');
      assert.strictEqual(options.env.PATH, f.bin);
      if (platform === 'win32') assert.deepStrictEqual(args.slice(0, -1), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File']);
      else assert.strictEqual(args.length, 1);
    } });
    await installPilcrow({}, f.deps);
    assert.ok(f.calls.findIndex((call) => call.confirmation) < f.calls.findIndex((call) => call.url));
    assert.match(f.calls.find((call) => call.url).url, /^https:\/\/astral\.sh\/uv\/0\.13\.7\/install\.(sh|ps1)$/);
    assert.ok(!fs.existsSync(f.installerFile()));
    assert.match(f.output(), /Pilcrow 0\.1\.1 is installed/);
  }
});

// The uv executables tried before installing, and the directory handed to Astral's installer.
async function uvLocations({ platform, home, env }) {
  let installDirectory;
  const f = fixture({ platform, available: 'missing', onBootstrap: (_command, _args, options) => {
    installDirectory = options.env.UV_UNMANAGED_INSTALL;
  } });
  if (home !== undefined) f.deps.home = home;
  Object.assign(f.deps.env, env);
  await installPilcrow({}, f.deps);
  const candidates = f.calls.filter((call) => call.args?.[0] === '--version' && !call.command.includes('pilcrow'))
    .map((call) => call.command);
  return { candidates, installDirectory };
}

test('Pilcrow keeps its own uv in an absolute data directory, ignoring relative XDG_DATA_HOME and LOCALAPPDATA', async () => {
  const cases = [
    // A relative variable is invalid, so the default under the home directory is used instead.
    { platform: 'linux', home: '/home/u', env: { XDG_DATA_HOME: 'data' }, expected: '/home/u/.local/share/otekin/uv' },
    { platform: 'linux', home: '/home/u', env: { XDG_DATA_HOME: './data' }, expected: '/home/u/.local/share/otekin/uv' },
    { platform: 'linux', home: '/home/u', env: { XDG_DATA_HOME: '' }, expected: '/home/u/.local/share/otekin/uv' },
    { platform: 'linux', home: '/home/u', env: { XDG_DATA_HOME: '/srv/data' }, expected: '/srv/data/otekin/uv' },
    // An absolute XDG_DATA_HOME still works without a usable home directory.
    { platform: 'linux', home: '', env: { XDG_DATA_HOME: '/srv/data' }, expected: '/srv/data/otekin/uv' },
    { platform: 'win32', home: 'C:\\Users\\u', env: { LOCALAPPDATA: 'Local' }, expected: 'C:\\Users\\u\\AppData\\Local\\otekin\\uv' },
    { platform: 'win32', home: 'C:\\Users\\u', env: { LOCALAPPDATA: 'D:Local' }, expected: 'C:\\Users\\u\\AppData\\Local\\otekin\\uv' },
    { platform: 'win32', home: 'C:\\Users\\u', env: { LOCALAPPDATA: 'D:\\Data' }, expected: 'D:\\Data\\otekin\\uv' },
    { platform: 'darwin', home: '/Users/u', env: { XDG_DATA_HOME: 'data' }, expected: '/Users/u/Library/Application Support/otekin/uv' }
  ];
  for (const { platform, home, env, expected } of cases) {
    const paths = platform === 'win32' ? path.win32 : path.posix;
    const { candidates, installDirectory } = await uvLocations({ platform, home, env });
    const managedUv = paths.join(expected, platform === 'win32' ? 'uv.exe' : 'uv');
    const label = `${platform} ${JSON.stringify(env)}`;
    assert.strictEqual(installDirectory, expected, label);
    assert.deepStrictEqual(candidates.slice(0, 2), ['uv', managedUv], label);
    // After installing, only the managed uv is checked again.
    assert.deepStrictEqual(candidates.slice(2), [managedUv], label);
    for (const candidate of candidates.slice(1)) assert.ok(paths.isAbsolute(candidate), `${label}: ${candidate}`);
  }
});

test('Pilcrow without an absolute data directory uses uv from PATH, or asks for a manual uv install', async () => {
  const cases = [
    { platform: 'linux', home: '', env: {} },
    { platform: 'linux', home: 'home/u', env: { XDG_DATA_HOME: 'data' } },
    { platform: 'darwin', home: '', env: {} },
    { platform: 'win32', home: '', env: { LOCALAPPDATA: 'Local' } }
  ];
  for (const { platform, home, env } of cases) {
    const label = `${platform} ${JSON.stringify({ home, ...env })}`;
    const onPath = fixture({ platform });
    onPath.deps.home = home;
    Object.assign(onPath.deps.env, env);
    await installPilcrow({}, onPath.deps);
    assert.match(onPath.output(), /Pilcrow 0\.1\.1 is installed/, label);
    assert.strictEqual(onPath.calls.find((call) => call.args?.includes('install')).command, 'uv', label);

    for (const nonInteractive of [false, true]) {
      const missing = fixture({ platform, available: 'missing' });
      missing.deps.home = home;
      Object.assign(missing.deps.env, env);
      await assert.rejects(installPilcrow({ nonInteractive }, missing.deps), (error) =>
        error instanceof Error && exitCodeOf(error) === undefined &&
        /uv is not installed, and otekin found no absolute home or data directory/.test(error.message) &&
        /https:\/\/docs\.astral\.sh\/uv\/getting-started\/installation\//.test(error.message), label);
      // Only uv on PATH was looked for: nothing was confirmed, downloaded, installed or run.
      assert.deepStrictEqual(missing.calls.map((call) => call.command), ['uv'], label);
      assert.strictEqual(missing.output(), '', label);
    }
  }
});

test('Pilcrow leaves a missing uv uninstalled when confirmation is declined or unavailable', async () => {
  const declined = fixture({ available: 'missing' });
  declined.deps.confirm = async () => false;
  await installPilcrow({}, declined.deps);
  assert.match(declined.output(), /cancelled/);
  assert.ok(!declined.calls.some((call) => call.url || call.args?.includes('install')));

  const unattended = fixture({ available: 'missing' });
  await assert.rejects(installPilcrow({ nonInteractive: true }, unattended.deps), /uv is not installed/);
  assert.ok(!unattended.calls.some((call) => call.confirmation || call.url || call.args?.includes('install')));

  const piped = fixture({ available: 'missing' });
  piped.deps.confirm = confirmUvInstall;
  piped.deps.stdin = terminalStream(false);
  await assert.rejects(installPilcrow({}, piped.deps), /uv is not installed/);
  assert.ok(!piped.calls.some((call) => call.url || call.args?.includes('install')));

  const installed = fixture();
  await installPilcrow({ nonInteractive: true }, installed.deps);
  assert.match(installed.output(), /is installed/);
  assert.ok(!installed.calls.some((call) => call.confirmation));
});

test('uv confirmation requires explicit yes, handles EOF and invalid answers, and cleans up', async () => {
  for (const [answer, expected] of /** @type {Array<[string | null, boolean]>} */ ([['y\n', true], [' YES \n', true], ['n\n', false], ['no\n', false], ['\n', false], [null, false], ['maybe\ny\n', true]])) {
    const input = terminalStream();
    const output = terminalStream();
    let text = '';
    output.on('data', (chunk) => { text += chunk; });
    const listeners = process.listenerCount('SIGINT');
    const pending = confirmUvInstall({ input, output });
    assert.match(text, /Install uv\? \[y\/N\]/);
    assert.match(text, /download and run Astral's official uv installer/);
    if (answer === null) input.end();
    else input.write(answer);
    assert.strictEqual(await pending, expected);
    if (answer?.startsWith('maybe')) assert.match(text, /Please answer y or n/);
    assert.strictEqual(process.listenerCount('SIGINT'), listeners);
    input.destroy();
    output.destroy();
  }
});

test('uv confirmation treats interruption as cancellation and does not accept piped yes', async () => {
  await assert.rejects(confirmUvInstall({ input: terminalStream(false), output: terminalStream() }), /uv is not installed/);
  await assert.rejects(confirmUvInstall({ input: terminalStream(), output: terminalStream(false) }), /uv is not installed/);
  const input = terminalStream();
  const output = terminalStream();
  const listeners = process.listenerCount('SIGINT');
  const pending = confirmUvInstall({ input, output });
  process.emit('SIGINT');
  await assert.rejects(pending, (error) => exitCodeOf(error) === 130);
  assert.strictEqual(process.listenerCount('SIGINT'), listeners);
  input.destroy();
  output.destroy();
});

test('Pilcrow stops on download, bootstrap, install, executable, or permission failures', async () => {
  for (const failure of ['download', 'bootstrap', 'install', 'verify', 'directory', 'permission']) {
    const f = fixture({ failure, available: ['download', 'bootstrap'].includes(failure) ? 'missing' : 'path' });
    await assert.rejects(installPilcrow({}, f.deps));
    assert.doesNotMatch(f.output(), /is installed/);
    if (f.installerFile()) assert.ok(!fs.existsSync(f.installerFile()));
    if (['download', 'bootstrap', 'permission'].includes(failure)) {
      assert.ok(!f.calls.some((call) => call.args?.includes('install')));
    }
  }
});

test('Pilcrow rejects unsupported platforms before downloading or executing anything', async () => {
  const f = fixture();
  f.deps.platform = 'freebsd';
  await assert.rejects(installPilcrow({}, f.deps), /supports Linux, macOS, and Windows/);
  assert.strictEqual(f.calls.length, 0);
});

test('installer process runner captures output, propagates failures, and cleans signal handlers', async () => {
  const before = process.listenerCount('SIGINT');
  const result = await runCommand(process.execPath, ['-e', 'process.stdout.write("ok")'], { capture: true });
  assert.strictEqual(result.stdout, 'ok');
  await assert.rejects(runCommand(process.execPath, ['-e', 'process.stderr.write("bad"); process.exit(7)'], { capture: true }),
    (error) => exitCodeOf(error) === 7 && error instanceof Error && /bad/.test(error.message));
  await assert.rejects(runCommand(path.join(__dirname, 'nonexistent-installer'), [], { capture: true }),
    (error) => error instanceof Error && 'code' in error && error.code === 'ENOENT');
  assert.strictEqual(process.listenerCount('SIGINT'), before);
});
