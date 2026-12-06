import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../../..');

describe('Tauri IPC contract between desktop-bridge.js and src-tauri/src/lib.rs', () => {
  const bridgeSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/shared/platform/desktop-bridge.js'), 'utf8');
  const rustLibSrc = fs.readFileSync(path.join(ROOT_DIR, 'src-tauri/src/lib.rs'), 'utf8');
  const cargoToml = fs.readFileSync(path.join(ROOT_DIR, 'src-tauri/Cargo.toml'), 'utf8');
  const tauriConf = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src-tauri/tauri.conf.json'), 'utf8'));
  const defaultCap = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src-tauri/capabilities/default.json'), 'utf8'));

  const expectedCommands = [
    'desktop_pick_save_path',
    'desktop_write_file',
    'desktop_open_external_url',
    'desktop_oauth_start',
    'desktop_oauth_wait',
    'desktop_oauth_cancel'
  ];

  it('defines and registers every desktop-bridge invoke command in src-tauri/src/lib.rs', () => {
    for (const cmd of expectedCommands) {
      assert.match(bridgeSrc, new RegExp(`['"]${cmd}['"]`), `Bridge should invoke ${cmd}`);
      assert.match(
        rustLibSrc,
        new RegExp(`#\\[tauri::command\\][\\s\\S]*?fn\\s+${cmd}\\s*\\(`),
        `Rust lib.rs must declare #[tauri::command] fn ${cmd}`
      );
      assert.match(
        rustLibSrc,
        new RegExp(`tauri::generate_handler!\\[[\\s\\S]*?\\b${cmd}\\b[\\s\\S]*?\\]`),
        `Rust lib.rs must register ${cmd} in tauri::generate_handler!`
      );
    }
  });

  it('aligns camelCase JS invoke arguments with Rust snake_case parameters and camelCase OAuth payload', () => {
    assert.match(bridgeSrc, /defaultPath:\s*safeFilename/);
    assert.match(bridgeSrc, /filterName:\s*filterSpec\.filterName/);
    assert.match(bridgeSrc, /extensions:\s*filterSpec\.extensions/);
    assert.match(rustLibSrc, /fn\s+desktop_pick_save_path[\s\S]*?default_path:\s*String[\s\S]*?filter_name:\s*String[\s\S]*?extensions:\s*Vec<String>/);

    assert.match(bridgeSrc, /'x-file-path':\s*encodeURIComponent/);
    assert.match(rustLibSrc, /\.get\("x-file-path"\)/);
    assert.match(rustLibSrc, /InvokeBody::Raw\(bytes\)/);

    assert.match(bridgeSrc, /'desktop_open_external_url',\s*\{\s*url:/);
    assert.match(rustLibSrc, /fn\s+desktop_open_external_url[\s\S]*?url:\s*String/);

    assert.match(bridgeSrc, /'desktop_oauth_wait',\s*\{[\s\S]*?state,[\s\S]*?timeoutMs:/);
    assert.match(rustLibSrc, /fn\s+desktop_oauth_wait[\s\S]*?state:\s*String[\s\S]*?timeout_ms:\s*Option<u64>/);

    assert.match(rustLibSrc, /#\[serde\(rename_all\s*=\s*"camelCase"\)\][\s\S]*?struct\s+DesktopOAuthPayload/);
    for (const field of ['state', 'mode', 'id_token', 'access_token', 'email', 'cancelled', 'error', 'error_message']) {
      assert.match(rustLibSrc, new RegExp(`struct\\s+DesktopOAuthPayload[\\s\\S]*?\\b${field}:`));
    }
  });

  it('configures valid Tauri v2 bundle identifier, plugins, capabilities, and generated icon files', () => {
    assert.notEqual(tauriConf.identifier, 'com.tauri.dev');
    assert.doesNotMatch(tauriConf.identifier, /\.app$/i);
    assert.match(tauriConf.identifier, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i);
    assert.equal(tauriConf.build.devUrl, 'http://localhost:3000');
    assert.equal(tauriConf.build.beforeBuildCommand, 'npm run build:tauri');
    assert.equal(tauriConf.build.frontendDist, '../dist');

    assert.match(cargoToml, /tauri-plugin-dialog\s*=/);
    assert.match(cargoToml, /tauri-plugin-opener\s*=/);
    assert.ok(defaultCap.permissions.includes('core:default'));
    assert.ok(defaultCap.permissions.includes('dialog:default'));
    assert.ok(defaultCap.permissions.includes('opener:default'));

    assert.ok(Array.isArray(tauriConf.bundle?.icon) && tauriConf.bundle.icon.length >= 4);
    for (const relIcon of tauriConf.bundle.icon) {
      const iconPath = path.join(ROOT_DIR, 'src-tauri', relIcon);
      assert.equal(fs.existsSync(iconPath), true, `Missing icon asset: ${relIcon}`);
      assert.ok(fs.statSync(iconPath).size > 0, `Empty icon asset: ${relIcon}`);
    }
  });

  it('keeps .github/workflows/desktop-release.yml free of nested single-quote YAML syntax bugs and aligned with package.json', () => {
    const wfPath = path.join(ROOT_DIR, '.github/workflows/desktop-release.yml');
    const wf = fs.readFileSync(wfPath, 'utf8');
    assert.match(wf, /id:\s*prep/);
    assert.match(wf, /required:\s*false/);
    assert.match(wf, /default:\s*''/);
    assert.match(wf, /require\(['"]\.\/package\.json['"]\)\.version/);
    assert.match(wf, /tagName:\s*\$\{\{\s*steps\.prep\.outputs\.tag\s*\}\}/);
    assert.match(wf, /releaseName:\s*InkNote Studio \$\{\{\s*steps\.prep\.outputs\.tag\s*\}\}/);
    assert.match(wf, /tauriScript:\s*'npm run tauri'/);
    assert.doesNotMatch(wf, /tauriScript:\s*'npm run tauri --'/);
    assert.doesNotMatch(wf, /releaseName:\s*'[^']*'\$\{\{|'\s*&&/);

    assert.match(wf, /npm run version:sync[\s\S]*npx --yes tsx --test/);
    const relWf = fs.readFileSync(path.join(ROOT_DIR, '.github/workflows/release.yml'), 'utf8');
    assert.match(relWf, /npm run version:sync[\s\S]*npx --yes tsx --test/);

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    assert.equal(tauriConf.version, pkg.version);
    const lockPath = path.join(ROOT_DIR, 'package-lock.json');
    if (fs.existsSync(lockPath)) {
      const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      assert.equal(lock.version, pkg.version);
      assert.equal(lock.packages[''].version, pkg.version);
    }
    assert.match(cargoToml, new RegExp(`^version = "${pkg.version.replace(/\./g, '\\.')}"$`, 'm'));
  });
});
