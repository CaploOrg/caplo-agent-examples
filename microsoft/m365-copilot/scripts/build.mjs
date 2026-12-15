#!/usr/bin/env node
/**
 * Builds the app package as a zip to upload by hand, for example by an admin in the Microsoft 365
 * admin center.
 * `wiqd plugin provision` builds and installs its own package; this one can add the optional
 * capabilities. Run it after provisioning, which fills in TEAMS_APP_ID and CAPLO_MCP_AUTH_ID.
 *
 * Usage, in this folder: node scripts/build.mjs <env>   (reads env/.env.<env>)
 * Output: build/caplo-copilot-<env>.zip
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const envName = process.argv[2];
if (!envName) fail('Usage: node scripts/build.mjs <env>, e.g. prod');

const envPath = join(root, 'env', `.env.${envName}`);
const env = parseEnv(envPath);

for (const name of ['TEAMS_APP_ID', 'CAPLO_MCP_AUTH_ID']) {
    if (!env[name]) {
        fail(
            `${name} is empty in ${envPath}. Run \`wiqd plugin provision --env ${envName}\` first.`
        );
    }
}
for (const name of ['CAPLO_MCP_URL', 'TEAMS_APP_VERSION']) {
    if (!env[name]) fail(`${name} is not set in ${envPath}. See env/.env.example.`);
}
if (!/^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(env.TEAMS_APP_ID)) {
    fail('TEAMS_APP_ID must be a GUID, as provisioning writes it. Clear it and provision again.');
}
if (!/^https:\/\/.+\/mcp$/.test(env.CAPLO_MCP_URL)) {
    fail(
        "CAPLO_MCP_URL must be the https URL of Caplo's /mcp endpoint, e.g. https://app.caplo.ai/mcp"
    );
}
env.APP_NAME_SUFFIX ??= '';

// Optional capabilities, off by default because they need a Microsoft 365 Copilot licence (or
// pay-as-you-go billing): without one, Microsoft refuses to install the whole app. Each folder
// under optional/ holds the capability object and the instructions section that goes with it.
const optional = [{ flag: 'ENABLE_SHAREPOINT', folder: 'sharepoint' }]
    .filter(({ flag }) => isEnabled(flag))
    .map(({ folder }) => join(root, 'optional', folder));

const source = join(root, 'appPackage');
const staging = join(root, 'build', envName);
rmSync(staging, { recursive: true, force: true });
mkdirSync(staging, { recursive: true });

for (const file of readdirSync(source)) {
    if (!statSync(join(source, file)).isFile()) continue;
    if (file.endsWith('.png')) {
        writeFileSync(join(staging, file), readFileSync(join(source, file)));
        continue;
    }
    const text = readFileSync(join(source, file), 'utf8').replace(
        /\$\{\{\s*([A-Z0-9_]+)\s*\}\}/g,
        (match, name) => {
            if (!(name in env)) fail(`${file} uses \${{${name}}}, which ${envPath} does not set.`);
            return file.endsWith('.json') ? JSON.stringify(env[name]).slice(1, -1) : env[name];
        }
    );
    writeFileSync(join(staging, file), addOptional(file, text));
}

const zipPath = join(root, 'build', `caplo-copilot-${envName}.zip`);
rmSync(zipPath, { force: true });
execFileSync('zip', [
    '-q',
    '-j',
    '-X',
    zipPath,
    ...readdirSync(staging).map(f => join(staging, f)),
]);
console.log(`Built ${zipPath} (SharePoint: ${isEnabled('ENABLE_SHAREPOINT') ? 'on' : 'off'})`);

/** Adds the enabled optional capabilities and their instructions. Also fails early on broken JSON. */
function addOptional(file, text) {
    if (file === 'declarativeAgent.json') {
        const agent = JSON.parse(text);
        const extra = optional.map(dir => JSON.parse(readFileSync(join(dir, 'capability.json'))));
        agent.capabilities = [...(agent.capabilities ?? []), ...extra];
        return `${JSON.stringify(agent, null, 4)}\n`;
    }
    if (file === 'instruction.txt') {
        const sections = optional.map(dir => readFileSync(join(dir, 'instruction.txt'), 'utf8'));
        return `${[text, ...sections].map(section => section.trim()).join('\n\n')}\n`;
    }
    if (file.endsWith('.json')) JSON.parse(text);
    return text;
}

function isEnabled(flag) {
    const value = (env[flag] ?? '').toLowerCase();
    if (value === 'true') return true;
    if (value === '' || value === 'false') return false;
    fail(`${flag} must be true or false, not "${env[flag]}".`);
}

function parseEnv(path) {
    let text;
    try {
        text = readFileSync(path, 'utf8');
    } catch {
        fail(`Missing ${path}. Copy env/.env.example to it and fill it in.`);
    }
    const values = {};
    for (const line of text.split(/\r?\n/)) {
        const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
        if (!match) continue;
        values[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
    return values;
}

function fail(message) {
    console.error(message);
    process.exit(1);
}
