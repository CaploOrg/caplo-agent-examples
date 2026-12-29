#!/usr/bin/env node
/**
 * Runs the architecture sync agent: Claude Code without a user, with the checked-out code to read
 * and Caplo's hosted MCP server to compare it with. action.yml calls this and passes the inputs as
 * environment variables.
 *
 *   1. Checks the inputs and the Caplo API key.
 *   2. Looks for an open draft from an earlier run, so that runs add to one draft.
 *   3. Lists the hosts the code names, so that every run starts from the same list.
 *   4. Runs the agent with instructions.md and every Caplo tool the API key allows.
 *   5. Writes the description of the draft, with a link to the repository, and keeps people's notes.
 *   6. Writes the job summary and the outputs of the action.
 */
import { spawn } from 'node:child_process';
import {
    appendFileSync,
    existsSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const actionRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Files that often hold secrets, also when they are committed. The agent can't read or search them. */
const SECRET_FILES = [
    '.env',
    '.env.local',
    '.env.development',
    '.env.test',
    '.env.staging',
    '.env.production',
    '*.pem',
    '*.key',
];

/** Folders and files that say nothing about the running system, so their hosts are left out. */
const SKIPPED_FOLDERS =
    /^(\..*|node_modules|bower_components|dist|build|out|target|coverage|tests?|__tests__|__mocks__|e2e|fixtures|docs?)$/i;
const SKIPPED_FILES =
    /(\.(test|spec|stories|min)\.\w+|\.d\.ts|\.(mdx?|txt|svg|csv|map|lock|snap|bpmn|pem|key)|[-.]lock\.\w+)$|^\.env(?!.*(example|sample|template))/i;
const MAX_FILE_BYTES = 1_000_000;
const MAX_HOSTS = 200;
const MAX_PLACES = 5;

/** The host in a URL of any scheme, or in an address such as "//cdn.example.com/script.js". */
const HOST = /(?:[a-z0-9]:|["'`(=])\/\/(?:[^\s"'`@/]*@)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?![\w.-]*@)/gi;
const NAMESPACE_HOSTS =
    /(^|\.)(w3\.org|schema\.org|json-schema\.org|xmlsoap\.org|omg\.org|example\.(com|net|org))$/;

/** The switches that send Claude Code to a cloud platform instead of the Anthropic API. */
const PROVIDERS = {
    anthropic: undefined,
    bedrock: 'CLAUDE_CODE_USE_BEDROCK',
    vertex: 'CLAUDE_CODE_USE_VERTEX',
    foundry: 'CLAUDE_CODE_USE_FOUNDRY',
};

/** Separates the text of the sync from the notes of people in the description of a draft. */
const NOTES_LINE =
    'The next sync replaces the text above this line. Notes below it are kept, so add yours here.';

/** What the agent answers with. Claude Code checks the answer against this schema. */
const RESULT_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['inSync', 'summary', 'changes', 'toCheck', 'draftDescription'],
    properties: {
        inSync: { type: 'boolean' },
        summary: { type: 'string' },
        changes: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['action', 'item', 'reason', 'evidence'],
                properties: {
                    action: { type: 'string', enum: ['add', 'update', 'delete'] },
                    item: {
                        type: 'string',
                        description:
                            'The entity with its type, or the relation, e.g. "Order API (application) flows to Billing (application)"',
                    },
                    reason: { type: 'string', description: 'One sentence' },
                    evidence: {
                        type: 'string',
                        description:
                            'Path and line in the codebase, e.g. "src/billing/client.ts:12"',
                    },
                },
            },
        },
        toCheck: { type: 'array', items: { type: 'string' } },
        draftDescription: { type: 'string' },
    },
};

const input = readInputs();

try {
    await main();
} catch (error) {
    // `::error::` shows the message on the run's summary page, not only in the log.
    console.log(`::error title=Caplo architecture sync::${escapeCommand(error.message)}`);
    process.exitCode = 1;
}

async function main() {
    await checkApiKey();
    const { openDraft: earlierDraft, newName } = await findDrafts();
    if (earlierDraft) console.log(`Continuing the open draft ${earlierDraft.url}`);

    const { result, costUsd } = await runAgent(buildPrompt(earlierDraft, newName));

    // Look the draft up instead of taking the agent's word for it.
    const draft = input.dryRun ? undefined : (await findDrafts()).openDraft;
    if (!input.dryRun && result.changes.length > 0 && !draft) {
        throw new Error(
            `The agent reported ${result.changes.length} change(s), but Caplo has no open draft named "${input.draftName}". Run the workflow again.`
        );
    }

    if (draft) await describeDraft(draft, earlierDraft, result.draftDescription);

    setOutput('in-sync', String(result.inSync));
    setOutput('draft-url', draft?.url ?? '');
    const summary = renderSummary(result, draft, costUsd);
    setOutput('summary', summary);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    console.log(`\n${summary}`);
}

function readInputs() {
    const env = name => (process.env[name] ?? '').trim();
    const flag = (name, label) => {
        const value = env(name).toLowerCase();
        if (value === 'true') return true;
        if (value === '' || value === 'false') return false;
        fail(`${label} must be true or false, not "${value}".`);
    };

    if (!env('CAPLO_API_KEY')) {
        fail(
            'caplo-api-key is empty. Add the key as a secret and pass it to the action. Workflows started from a fork or by Dependabot get no secrets.'
        );
    }
    const provider = env('SYNC_LLM_PROVIDER').toLowerCase() || 'anthropic';
    if (!Object.hasOwn(PROVIDERS, provider)) {
        fail(`llm-provider must be one of ${Object.keys(PROVIDERS).join(', ')}.`);
    }
    if (provider === 'anthropic' && !env('ANTHROPIC_API_KEY')) {
        fail(
            'anthropic-api-key is empty. Pass a key, or set llm-provider to bedrock, vertex or foundry.'
        );
    }
    const caploUrl = env('SYNC_CAPLO_URL').replace(/\/+$/, '');
    if (
        !/^https:\/\//.test(caploUrl) &&
        !/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(caploUrl)
    ) {
        fail('caplo-url must be an https URL, e.g. https://app.caplo.ai');
    }

    const workspace = resolve(process.env.GITHUB_WORKSPACE || process.cwd());
    const codebase = resolve(workspace, env('SYNC_PATH') || '.');
    const path = relative(workspace, codebase);
    if (path.startsWith('..')) fail('path must be a folder inside the repository.');
    if (!existsSync(codebase) || !statSync(codebase).isDirectory()) {
        fail(`${path || 'The workspace'} is not a folder. Did actions/checkout run first?`);
    }

    const maxBudgetUsd = env('SYNC_MAX_BUDGET_USD');
    if (maxBudgetUsd && !(Number(maxBudgetUsd) > 0)) {
        fail(`max-budget-usd must be a number above 0, not "${maxBudgetUsd}".`);
    }

    const repository = process.env.GITHUB_REPOSITORY || 'local';
    const component = path ? `${repository}/${path}` : repository;
    // GitHub sets both variables. Without them, on your own machine for example, there is no link.
    const server = process.env.GITHUB_SERVER_URL;
    const repositoryUrl =
        server && process.env.GITHUB_REPOSITORY ? `${server}/${repository}` : undefined;
    return {
        allowDeletes: flag('SYNC_ALLOW_DELETES', 'allow-deletes'),
        application: env('SYNC_APPLICATION'),
        caploUrl,
        codebase,
        commit: process.env.GITHUB_SHA ?? '',
        component,
        draftName: `Architecture sync: ${component}`,
        dryRun: flag('SYNC_DRY_RUN', 'dry-run'),
        instructions: env('SYNC_INSTRUCTIONS'),
        maxBudgetUsd,
        model: env('SYNC_MODEL'),
        provider,
        sourceLine: repositoryUrl && `Source: [${repository}](${repositoryUrl})`,
    };
}

async function caploApi(path) {
    let response;
    try {
        response = await fetch(`${input.caploUrl}/api/v1${path}`, {
            headers: { Authorization: `Bearer ${process.env.CAPLO_API_KEY.trim()}` },
            signal: AbortSignal.timeout(30_000),
        });
    } catch (error) {
        throw new Error(`Can't reach Caplo at ${input.caploUrl}: ${error.message}`);
    }
    if (response.ok) return response.json();
    const hints = {
        401: 'The Caplo API key is wrong, revoked or expired. Create a new one under Settings > API keys and update the secret.',
        403: 'The Caplo API key has no access. The person who created it may have left the workspace.',
        429: 'The Caplo API key made too many requests. Wait a minute and run the workflow again.',
    };
    throw new Error(hints[response.status] ?? `Caplo answered ${response.status} on ${path}.`);
}

async function checkApiKey() {
    const { api_key: key, workspace } = await caploApi('/me');
    const needed = ['entities:write', 'relations:write', 'drafts:write'];
    const missing = needed.filter(scope => !key.scopes.includes(scope));
    if (!input.dryRun && missing.length > 0) {
        throw new Error(
            `The Caplo API key "${key.name}" can't write drafts (missing ${missing.join(', ')}). Create a key with Read and write access, or set dry-run to true.`
        );
    }
    console.log(`Caplo workspace: ${workspace.name ?? workspace.id} (API key "${key.name}")`);
}

/**
 * The draft of an earlier run that nobody has published yet, found by its name, and the name for a
 * new one. A published draft keeps its name in Caplo, so the draft after it gets a number:
 * "Architecture sync: owner/repository (2)".
 */
async function findDrafts() {
    const taken = new Set();
    let openDraft;
    let cursor;
    do {
        const query = new URLSearchParams({ limit: '100' });
        if (cursor) query.set('cursor', cursor);
        const page = await caploApi(`/drafts?${query}`);
        for (const draft of page.data.filter(({ name }) => isSyncDraftName(name))) {
            taken.add(draft.name);
            if (draft.status === 'open') openDraft ??= draft;
        }
        cursor = page.next_cursor;
    } while (cursor);

    let newName = input.draftName;
    for (let number = 2; taken.has(newName); number++) newName = `${input.draftName} (${number})`;
    return { openDraft, newName };
}

function isSyncDraftName(name) {
    if (!name.startsWith(input.draftName)) return false;
    return /^( \(\d+\))?$/.test(name.slice(input.draftName.length));
}

/**
 * Writes the agent's text in the description of the draft, between the link to the repository and
 * NOTES_LINE. Text that people wrote above the link or below that line stays.
 */
async function describeDraft(draft, earlierDraft, text) {
    // The agent is told to leave the description alone. If it replaced it anyway, the notes are
    // still in the text from before the run.
    const current = draft.description?.includes(NOTES_LINE)
        ? draft.description
        : (earlierDraft?.description ?? '');
    const { above, own, notes } = splitDescription(current);
    const newText = text
        .split(NOTES_LINE)[0]
        .replace(input.sourceLine ?? '', '')
        .trim();
    const description = [above, input.sourceLine, newText || own, NOTES_LINE, notes]
        .filter(Boolean)
        .join('\n\n');
    if (description === draft.description) return;

    try {
        // The REST API can't change a draft, the MCP tool can.
        await callCaploTool('update_draft', { draftId: draft.id, description });
    } catch (error) {
        // The changes are in the draft, so an old description is no reason to fail the run.
        console.log(
            `::warning title=Caplo architecture sync::${escapeCommand(`The description of the draft is not up to date: ${error.message}`)}`
        );
    }
}

function splitDescription(description) {
    const end = description.indexOf(NOTES_LINE);
    // Without the line there is no telling who wrote what, so all of it counts as notes.
    if (end === -1) return { above: '', own: '', notes: description.trim() };
    const link = input.sourceLine ? description.lastIndexOf(input.sourceLine, end) : -1;
    return {
        above: link === -1 ? '' : description.slice(0, link).trim(),
        own: description.slice(link === -1 ? 0 : link + input.sourceLine.length, end).trim(),
        notes: description.slice(end + NOTES_LINE.length).trim(),
    };
}

async function callCaploTool(name, args) {
    const response = await fetch(`${input.caploUrl}/mcp`, {
        method: 'POST',
        headers: {
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${process.env.CAPLO_API_KEY.trim()}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: args },
        }),
        signal: AbortSignal.timeout(30_000),
    });
    const body = await response.text();
    if (!response.ok) throw new Error(`Caplo answered ${response.status} on ${name}.`);
    // The answer is one JSON message, sent as plain JSON or as an event stream.
    const data = body.match(/^data: ?(\{.*)$/m)?.[1] ?? body;
    const { error, result } = JSON.parse(data);
    if (error || result?.isError) {
        throw new Error(error?.message ?? result.content?.[0]?.text ?? `${name} failed.`);
    }
}

/**
 * The hosts that the code names, with the first line in each file that does. Without this list, what a
 * run finds depends on the searches the agent thinks of. Holds host names only: the rest of a URL can
 * be secret.
 */
function findHosts() {
    const places = new Map();
    const visit = folder => {
        const entries = readdirSync(folder, { withFileTypes: true });
        for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
            const path = join(folder, entry.name);
            if (entry.isDirectory()) {
                if (!SKIPPED_FOLDERS.test(entry.name)) visit(path);
                continue;
            }
            if (!entry.isFile() || SKIPPED_FILES.test(entry.name)) continue;
            if (statSync(path).size > MAX_FILE_BYTES) continue;
            const text = readFileSync(path, 'utf8');
            if (text.includes('\0')) continue;
            const found = new Set();
            text.split('\n').forEach((line, index) => {
                for (const [, name] of line.matchAll(HOST)) {
                    const host = name.toLowerCase();
                    if (found.has(host) || NAMESPACE_HOSTS.test(host)) continue;
                    found.add(host);
                    if (!places.has(host)) places.set(host, []);
                    places.get(host).push(`${relative(input.codebase, path)}:${index + 1}`);
                }
            });
        }
    };
    visit(input.codebase);
    return [...places].sort(([a], [b]) => (a < b ? -1 : 1));
}

function buildPrompt(draft, newName) {
    const lines = [
        'Compare this codebase with Caplo and follow your instructions.',
        '',
        `- Codebase: ${input.component}, checked out in the current folder`,
        input.commit && `- Commit: ${input.commit}`,
        input.application
            ? `- What it implements in Caplo: ${input.application}`
            : '- What it implements in Caplo: not given, find it yourself',
        input.dryRun && '- Dry run: yes. Change nothing in Caplo, only report.',
        !input.dryRun && `- Draft name: ${draft?.name ?? newName}`,
        draft && `- Draft id: ${draft.id} (an open draft from an earlier run)`,
        !input.dryRun && `- Deletions allowed: ${input.allowDeletes ? 'yes' : 'no'}`,
    ];
    const hosts = findHosts();
    if (hosts.length > 0) {
        lines.push('', 'Hosts that the code names, found by a script:', '');
        for (const [host, places] of hosts.slice(0, MAX_HOSTS)) {
            const rest = places.length - MAX_PLACES;
            const more = rest > 0 ? ` and ${rest} other files` : '';
            lines.push(`- ${host}: ${places.slice(0, MAX_PLACES).join(', ')}${more}`);
        }
        if (hosts.length > MAX_HOSTS) lines.push(`- and ${hosts.length - MAX_HOSTS} other hosts`);
    }
    if (input.instructions) {
        lines.push('', 'Extra instructions from the team that owns this codebase:', '');
        lines.push(input.instructions);
    }
    return lines.filter(line => typeof line === 'string').join('\n');
}

/** Runs Claude Code and returns its checked result. */
async function runAgent(prompt) {
    // The key stays in the environment: Claude Code fills in ${CAPLO_API_KEY} itself.
    const mcpConfig = {
        mcpServers: {
            caplo: {
                type: 'http',
                url: `${input.caploUrl}/mcp`,
                headers: { Authorization: 'Bearer ${CAPLO_API_KEY}' },
            },
        },
    };
    const args = [
        '--print',
        '--output-format=stream-json',
        '--verbose',
        '--no-session-persistence',
        // Ignores what the checked-out repository configures for Claude Code (settings, hooks,
        // CLAUDE.md, skills and MCP servers) and keeps file reads inside the checkout. Don't add
        // --bare: it takes away Glob and Grep.
        '--restricted',
        '--disable-slash-commands',
        '--strict-mcp-config',
        `--mcp-config=${JSON.stringify(mcpConfig)}`,
        // No shell, no web and no file writes on the runner. In Caplo, the API key decides: its MCP
        // server only offers the tools the key may call.
        '--tools=Read,Glob,Grep',
        '--allowedTools=mcp__caplo__*',
        `--disallowedTools=${SECRET_FILES.map(file => `Read(**/${file})`).join(',')}`,
        '--permission-mode=dontAsk',
        `--append-system-prompt-file=${join(actionRoot, 'instructions.md')}`,
        `--json-schema=${JSON.stringify(RESULT_SCHEMA)}`,
    ];
    if (input.model) args.push(`--model=${input.model}`);
    if (input.maxBudgetUsd) args.push(`--max-budget-usd=${input.maxBudgetUsd}`);

    // An own config folder, so that a self-hosted runner's Claude Code sign-in isn't used.
    const configDir = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'caplo-sync-'));
    const env = {
        ...process.env,
        CAPLO_API_KEY: process.env.CAPLO_API_KEY.trim(),
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        CLAUDE_CONFIG_DIR: configDir,
        DISABLE_UPDATES: '1',
    };
    if (PROVIDERS[input.provider]) env[PROVIDERS[input.provider]] = '1';
    if (!env.ANTHROPIC_API_KEY) delete env.ANTHROPIC_API_KEY;

    console.log(
        `Reading ${input.component} and comparing it with Caplo${input.dryRun ? ' (dry run)' : ''}`
    );
    const child = spawn(process.env.CLAUDE_BIN || 'claude', args, {
        cwd: input.codebase,
        env,
        stdio: ['pipe', 'pipe', 'inherit'],
    });
    let startError;
    const exit = new Promise(done => {
        child.once('error', error => {
            startError = error;
            done();
        });
        child.once('close', done);
    });
    child.stdin.on('error', () => {}); // The process ended early: its exit says why.
    child.stdin.end(prompt);

    try {
        let final;
        for await (const line of createInterface({ input: child.stdout })) {
            const event = parseEvent(line);
            if (event?.type === 'system' && event.subtype === 'init') {
                // Without Caplo, Claude Code would go on and compare the code with nothing.
                const caplo = event.mcp_servers?.find(({ name }) => name === 'caplo');
                if (caplo?.status !== 'connected') {
                    throw new Error(
                        `The agent can't connect to ${input.caploUrl}/mcp (${caplo?.status ?? 'not loaded'}). Run the workflow again.`
                    );
                }
                console.log(`Model: ${event.model}`);
            }
            if (event?.type === 'assistant') logToolCalls(event);
            if (event?.type === 'result') final = event;
        }
        const exitCode = await exit;
        if (startError) throw new Error(`Can't start Claude Code: ${startError.message}`);
        return readResult(final, exitCode);
    } finally {
        child.kill();
        await exit;
        rmSync(configDir, { recursive: true, force: true });
    }
}

function parseEvent(line) {
    try {
        return JSON.parse(line);
    } catch {
        return undefined;
    }
}

/** Shows progress. Caplo calls go by name only, so the log doesn't hold workspace content. */
function logToolCalls({ message }) {
    for (const block of message?.content ?? []) {
        if (block.type !== 'tool_use') continue;
        if (block.name.startsWith('mcp__caplo__')) {
            console.log(`  Caplo  ${block.name.slice('mcp__caplo__'.length)}`);
        } else if (['Read', 'Glob', 'Grep'].includes(block.name)) {
            const target = block.input.file_path ?? block.input.pattern ?? '';
            console.log(
                `  ${block.name.padEnd(5)}  ${String(target).replace(`${input.codebase}/`, '')}`
            );
        }
    }
}

function readResult(final, exitCode) {
    if (!final) throw new Error(`Claude Code stopped without a result (exit code ${exitCode}).`);
    if (final.subtype === 'error_max_budget_usd') {
        throw new Error(
            `The run reached max-budget-usd (${input.maxBudgetUsd}) before it was done. A draft it started may be incomplete: the next run continues it. Raise the limit, or point path at a smaller part of the repository.`
        );
    }
    if (final.is_error || final.subtype !== 'success' || !final.structured_output) {
        const detail = final.errors?.join('; ') || final.result || final.subtype;
        throw new Error(`The agent did not finish: ${detail}`);
    }
    return { result: final.structured_output, costUsd: final.total_cost_usd };
}

function renderSummary({ changes, inSync, summary, toCheck }, draft, costUsd) {
    let title = `${changes.length} ${changes.length === 1 ? 'difference' : 'differences'} between the codebase and Caplo`;
    if (inSync) title = 'Caplo matches the codebase';
    else if (changes.length === 0) title = 'Nothing compared yet: the agent needs your input';
    const lines = [`## ${title}`, '', cell(summary), ''];
    if (draft) lines.push(`**[Review the draft in Caplo](${draft.url})**`, '');
    if (input.dryRun && !inSync) lines.push('Dry run: these are proposals, not changes.', '');
    if (changes.length > 0) {
        lines.push('| Change | What | Why | Found in |', '| --- | --- | --- | --- |');
        for (const change of changes) {
            lines.push(
                `| ${cell(change.action)} | ${cell(change.item)} | ${cell(change.reason)} | ${cell(change.evidence)} |`
            );
        }
        lines.push('');
    }
    if (toCheck.length > 0) {
        lines.push('### To check by hand', '', ...toCheck.map(item => `- ${cell(item)}`), '');
    }
    const cost = typeof costUsd === 'number' ? `, about $${costUsd.toFixed(2)} in model usage` : '';
    lines.push(`<sub>${cell(input.component)}${cost}</sub>`, '');
    return lines.join('\n');
}

/** One line of plain text: the agent's words can't add HTML, link text or table cells. */
function cell(text) {
    return String(text)
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[\\`*_[\]<>|]/g, '\\$&');
}

function setOutput(name, value) {
    if (!process.env.GITHUB_OUTPUT) return;
    const end = `end-${Math.random().toString(36).slice(2)}`;
    appendFileSync(process.env.GITHUB_OUTPUT, `${name}<<${end}\n${value}\n${end}\n`);
}

function escapeCommand(text) {
    return text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function fail(message) {
    console.log(`::error title=Caplo architecture sync::${escapeCommand(message)}`);
    process.exit(1);
}
