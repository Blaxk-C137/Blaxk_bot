#!/usr/bin/env node
// update-baileys.js — keep @whiskeysockets/baileys on the latest stable.
//
// Run periodically (watchdog/cron). Behaviour:
//   1. Ask the npm registry for the `latest` dist-tag (stable only, never
//      prerelease/next) through the egress proxy when one is set.
//   2. If it is not newer than the installed version, exit 0 quietly.
//   3. If newer: back up package.json + package-lock.json, install the new
//      version (postinstall re-applies scripts/patch-baileys.js), run the
//      test suite, and restart the bot via run.sh (direct launch inheriting
//      this shell's live proxy env; systemd's saved env goes stale).
//   4. Verify "BlaxkBot Connected!" appears in /tmp/blaxkbot.log within 90s.
//   5. On any failure (install, tests, or no connection): restore the
//      backups, reinstall the previous version, restart, and exit 1 so the
//      watchdog reports it. Session/pairing files are never touched.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PKG = path.join(ROOT, 'package.json');
const LOCK = path.join(ROOT, 'package-lock.json');
const LOG = '/tmp/blaxkbot.log';
const NAME = '@whiskeysockets/baileys';

function log(line) { process.stdout.write(`[update-baileys] ${line}\n`); }

function installedVersion() {
    return require(path.join(ROOT, 'node_modules', NAME, 'package.json')).version;
}

// Minimal semver compare for stable x.y.z versions.
function isNewer(a, b) {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    }
    return false;
}

function latestStable() {
    return new Promise((resolve, reject) => {
        const proxyUrl = process.env.HTTPS_PROXY || process.env.https_proxy;
        const options = { timeout: 20000, headers: { accept: 'application/json' } };
        if (proxyUrl) {
            options.agent = new (require('https-proxy-agent').HttpsProxyAgent)(proxyUrl);
        }
        const req = require('https').get(
            `https://registry.npmjs.org/-/package/${encodeURIComponent(NAME)}/dist-tags`,
            options,
            (res) => {
                let data = '';
                res.on('data', (c) => { data += c; });
                res.on('end', () => {
                    try {
                        const tags = JSON.parse(data);
                        if (!tags.latest || tags.latest.includes('-')) {
                            return reject(new Error(`no stable latest tag (${tags.latest})`));
                        }
                        resolve(tags.latest);
                    } catch (e) { reject(e); }
                });
            }
        );
        req.on('timeout', () => { req.destroy(); reject(new Error('registry timeout')); });
        req.on('error', reject);
    });
}

function run(cmd, args, timeoutMs) {
    execFileSync(cmd, args, { cwd: ROOT, stdio: 'inherit', timeout: timeoutMs });
}

function restartAndVerify() {
    const before = fs.existsSync(LOG) ? fs.statSync(LOG).size : 0;
    // Stop whatever is running (systemd loop or direct launch), then start
    // fresh via run.sh so the bot inherits this shell's live proxy env.
    try { run('systemctl', ['stop', 'blaxkbot'], 30000); } catch { /* not running */ }
    try { run('pkill', ['-f', '(^|/)node src/index\\.js$'], 10000); } catch { /* not running */ }
    execFileSync('sleep', ['2']);
    run('bash', [path.join(ROOT, 'run.sh')], 30000);
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
        if (fs.existsSync(LOG)) {
            const tail = fs.readFileSync(LOG, 'utf8').slice(before);
            if (tail.includes('BlaxkBot Connected!')) return true;
            if (tail.includes('Logged out (401)')) return false;
        }
        execFileSync('sleep', ['5']);
    }
    return false;
}

async function main() {
    const current = installedVersion();
    const latest = await latestStable();
    log(`installed ${current}, latest stable ${latest}`);
    if (!isNewer(latest, current)) {
        log('already on latest stable; nothing to do');
        return;
    }

    const pkgBackup = fs.readFileSync(PKG);
    const lockBackup = fs.existsSync(LOCK) ? fs.readFileSync(LOCK) : null;
    const rollback = (why) => {
        log(`ROLLBACK: ${why}; restoring ${current}`);
        fs.writeFileSync(PKG, pkgBackup);
        if (lockBackup) fs.writeFileSync(LOCK, lockBackup);
        try { run('npm', ['install', '--no-audit', '--no-fund'], 300000); } catch { /* best effort */ }
        try { restartAndVerify(); } catch { /* watchdog will report */ }
        process.exit(1);
    };

    try {
        run('npm', ['install', `${NAME}@${latest}`, '--no-audit', '--no-fund'], 300000);
    } catch (e) { return rollback(`install failed: ${e.message}`); }

    try {
        run('npm', ['test'], 300000);
    } catch (e) { return rollback('test suite failed on new version'); }

    let connected = false;
    try { connected = restartAndVerify(); } catch { connected = false; }
    if (!connected) return rollback('bot did not connect on new version');

    log(`updated ${current} -> ${latest}, tests passed, bot reconnected`);
}

if (require.main === module) {
    main().catch((e) => { log(`check failed: ${e.message}`); process.exit(1); });
}

module.exports = { isNewer };
