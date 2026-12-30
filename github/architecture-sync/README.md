# Caplo architecture sync for GitHub Actions

Code changes every day, and architecture documentation rarely keeps up. A team adds a payment
provider, moves to another database or starts sending data to a new system, and the architecture
repository still shows last year's landscape.

This GitHub Action closes that gap. An AI agent reads your codebase, compares it with your
[Caplo](https://caplo.ai) workspace, and puts what is missing or wrong in a **Caplo draft**. An
architect reviews the draft and publishes it. Nothing changes in your live workspace until then.

```mermaid
flowchart LR
  code["Your repository"] --> agent["Sync agent, in GitHub Actions"]
  caplo["Live Caplo workspace"] --> agent
  agent -->|"only when something differs"| draft["Caplo draft"]
  draft --> review["A person reviews and publishes"]
  review --> caplo
```

You add it to a repository with one workflow file. There is nothing to host.

> **This action needs Claude models.** The agent is [Claude Code](https://code.claude.com/docs/en/overview), which
> runs on Claude through Anthropic, Amazon Bedrock, Google Cloud Vertex AI or Microsoft Foundry. It doesn't
> work with other models, such as GPT, Gemini or Mistral.

**What it finds**, for example:

- a service in the repository that Caplo doesn't have
- a system the code calls, such as Stripe or Salesforce, without a relation in Caplo
- a database or message broker that changed
- something in Caplo that has no trace in the code any more, reported for you to check

**What you get from a run:**

- a shared draft in Caplo. Its description links to the repository, and names the file and line that prove
  each change
- a report on the page of the workflow run, with a link to the draft
- no draft when Caplo already matches the code

## Quick start

You need:

- a Caplo workspace, and a workspace admin to create an API key
- access to Claude models: an Anthropic API key, or Claude turned on in your Amazon Bedrock, Google Cloud
  Vertex AI or Microsoft Foundry account
- permission to add secrets and workflows to the GitHub repository

### 1. Create a Caplo API key

In Caplo, open **Settings > API keys** and create a key with **Read and write** access. Copy it right
away: Caplo shows it once.

Under **Team**, choose a team that may **Create**, **Update** and **Delete** entities and relations. The
**Everyone** team may, unless an admin changed it under **Settings > Access control**. A team with only
**Read** isn't enough: the team also limits what a key may do in a draft, so Caplo refuses the changes of the
sync. See [Members and access](https://docs.caplo.ai/docs/members-and-access).

The action writes only in a draft, but the key can do more: anyone who has it can also change your live
workspace through Caplo's REST API. Store it only as a secret, and revoke it under **Settings > API keys** if
it leaks.

### 2. Add the secrets to GitHub

In your repository, open **Settings > Secrets and variables > Actions** and add:

| Secret              | Value                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CAPLO_API_KEY`     | The key from step 1. It starts with `caplo_sk_`.                                                                                                          |
| `ANTHROPIC_API_KEY` | A key from the [Claude Console](https://platform.claude.com/settings/keys). Not needed for [Bedrock, Vertex AI or Foundry](#choose-where-the-model-runs). |

To use the action in many repositories, add them once as organization secrets.

### 3. Add the workflow

Save this as `.github/workflows/caplo-architecture-sync.yml`:

```yaml
name: Caplo architecture sync

on:
    push:
        branches: [main] # after every merge to main
    workflow_dispatch: # the Run workflow button

permissions:
    contents: read

concurrency:
    group: caplo-architecture-sync

jobs:
    sync:
        runs-on: ubuntu-latest
        timeout-minutes: 30
        steps:
            - uses: actions/checkout@v7
              with:
                  persist-credentials: false

            - uses: CaploOrg/caplo-agent-examples/github/architecture-sync@v1
              with:
                  caplo-api-key: ${{ secrets.CAPLO_API_KEY }}
                  anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
                  application: Order Service # its name in Caplo
                  dry-run: true
```

If your default branch isn't `main`, change it under `branches`.

Change `application` to the name this codebase has in Caplo. You can leave it out: the agent then looks
for it. When it isn't sure, it changes nothing and reports the applications it found.

### 4. Try it, then turn off the dry run

Merge the workflow to `main`. That starts the first run, which you find under **Actions > Caplo
architecture sync**. With `dry-run: true` the agent only reports what it would change. Read the report on
the page of the run. To run it again without a merge, use **Run workflow** there.

When the report makes sense, remove the `dry-run` line. The next run that finds a difference creates a
draft named `Architecture sync: <owner>/<repository>`. Open it from the report, review it and publish it
in Caplo. See [Drafts](https://docs.caplo.ai/docs/drafts).

## Choose where the model runs

The agent runs on Claude models only. `llm-provider` sets where they run. Access to the cloud platform isn't
enough on its own: the Claude models must be available in your account there. For a cloud platform, sign in to it in an
earlier step or pass its settings with `env`, and leave `anthropic-api-key` out.

### Amazon Bedrock

There is no `ANTHROPIC_API_KEY` with Bedrock. Set `llm-provider: bedrock` and sign in to AWS in one of these
ways:

| Sign-in                             | Secrets to add in GitHub                     | When to use it                               |
| ----------------------------------- | -------------------------------------------- | -------------------------------------------- |
| [Bedrock API key](#bedrock-api-key) | `AWS_BEARER_TOKEN_BEDROCK`                   | The quickest way to start                    |
| [IAM role](#iam-role)               | None                                         | Best for production: there is no key to leak |
| [IAM access key](#iam-access-key)   | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | When your company already works with these   |

The AWS region is always needed, and isn't a secret. The role or user needs the permissions in
[Claude Code on Amazon Bedrock](https://code.claude.com/docs/en/amazon-bedrock#iam-configuration), and the AWS
account needs access to the Claude models.

#### Bedrock API key

Create a long-term API key in the Amazon Bedrock console under **API keys**, and add it as the secret
`AWS_BEARER_TOKEN_BEDROCK`. Then use this as the sync step:

```yaml
- uses: CaploOrg/caplo-agent-examples/github/architecture-sync@v1
  env:
      AWS_REGION: eu-west-1
      AWS_BEARER_TOKEN_BEDROCK: ${{ secrets.AWS_BEARER_TOKEN_BEDROCK }}
  with:
      caplo-api-key: ${{ secrets.CAPLO_API_KEY }}
      llm-provider: bedrock
      application: Order Service
```

#### IAM role

GitHub signs in to AWS with a short-lived token, so nothing is stored. Set up the role once, as in
[Configuring OpenID Connect in AWS](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws).
Add `id-token: write` to the `permissions` of the workflow, and replace the sync step with these two:

```yaml
- uses: aws-actions/configure-aws-credentials@v6
  with:
      role-to-assume: arn:aws:iam::123456789012:role/caplo-architecture-sync
      aws-region: eu-west-1

- uses: CaploOrg/caplo-agent-examples/github/architecture-sync@v1
  with:
      caplo-api-key: ${{ secrets.CAPLO_API_KEY }}
      llm-provider: bedrock
      application: Order Service
```

#### IAM access key

Use the step of the Bedrock API key, with this `env`:

```yaml
env:
    AWS_REGION: eu-west-1
    AWS_ACCESS_KEY_ID: ${{ secrets.AWS_ACCESS_KEY_ID }}
    AWS_SECRET_ACCESS_KEY: ${{ secrets.AWS_SECRET_ACCESS_KEY }}
```

#### The model in EU and Asia Pacific regions

In these regions, `sonnet` stays on Claude Sonnet 4.5 until your AWS account lists Claude Sonnet 5.6 for that
region, so that requests don't leave it. The log of the run shows which model it used. To see what your
account has:

```bash
aws bedrock list-inference-profiles --region eu-west-1 --query "inferenceProfileSummaries[].inferenceProfileId"
```

If requests may run outside your region, add `ANTHROPIC_BEDROCK_REGION_PREFIX: global` to the `env` of the
sync step to get the newest version.

### Google Cloud Vertex AI

This also needs `id-token: write` in the `permissions` of the workflow.

```yaml
- uses: google-github-actions/auth@v3
  with:
      workload_identity_provider: ${{ secrets.GCP_WORKLOAD_IDENTITY_PROVIDER }}
      service_account: ${{ secrets.GCP_SERVICE_ACCOUNT }}

- uses: CaploOrg/caplo-agent-examples/github/architecture-sync@v1
  env:
      ANTHROPIC_VERTEX_PROJECT_ID: my-project
      CLOUD_ML_REGION: global
  with:
      caplo-api-key: ${{ secrets.CAPLO_API_KEY }}
      llm-provider: vertex
```

### Microsoft Foundry

```yaml
- uses: CaploOrg/caplo-agent-examples/github/architecture-sync@v1
  env:
      ANTHROPIC_FOUNDRY_RESOURCE: my-foundry-resource
      ANTHROPIC_FOUNDRY_API_KEY: ${{ secrets.ANTHROPIC_FOUNDRY_API_KEY }}
  with:
      caplo-api-key: ${{ secrets.CAPLO_API_KEY }}
      llm-provider: foundry
      model: my-claude-sonnet-deployment
```

### Which model

The default, `sonnet`, is the newest Claude Sonnet, with [an exception on Bedrock](#the-model-in-eu-and-asia-pacific-regions).
For a large or complicated codebase, `opus` can find more, and costs more. To stay on one version, give its
full ID as your platform writes it, for example `claude-sonnet-5-6` on the Anthropic API or
`us.anthropic.claude-sonnet-5-6` on Bedrock.

Claude Opus 5.6 needs 30 days of data retention at the model provider, and Claude Sonnet 5.6 doesn't. If your
organization has an agreement for zero data retention, stay on `sonnet`.

## Inputs

| Input                 | Required | Default                | What it does                                                                                             |
| --------------------- | -------- | ---------------------- | -------------------------------------------------------------------------------------------------------- |
| `caplo-api-key`       | Yes      |                        | Caplo workspace API key. **Read and write**, or **Read only** for a dry run                              |
| `anthropic-api-key`   | \*       |                        | Anthropic API key. \*Required when `llm-provider` is `anthropic`                                         |
| `llm-provider`        | No       | `anthropic`            | `anthropic`, `bedrock`, `vertex` or `foundry`                                                            |
| `model`               | No       | `sonnet`               | A model alias or a full model ID                                                                         |
| `application`         | No       |                        | What this codebase implements, by its name in Caplo. Separate several names with commas                  |
| `path`                | No       | `.`                    | Folder to compare. See [Several applications in one repository](#several-applications-in-one-repository) |
| `instructions`        | No       |                        | Extra instructions for the agent. See [Steer the agent](#steer-the-agent)                                |
| `dry-run`             | No       | `false`                | `true` tells the agent to only report, and change nothing in Caplo                                       |
| `max-budget-usd`      | No       | `10`                   | Stops the run when its estimated model cost reaches this amount                                          |
| `caplo-url`           | No       | `https://app.caplo.ai` | Address of Caplo                                                                                         |
| `claude-code-version` | No       | `2.1.358`              | Version of [Claude Code](https://code.claude.com/docs) that runs the agent                               |

## Outputs

| Output      | What it holds                                                                       |
| ----------- | ----------------------------------------------------------------------------------- |
| `in-sync`   | `true` when Caplo already matches the codebase, otherwise `false`                   |
| `draft-url` | Link to the open draft of this codebase. Empty when there is none, and in a dry run |
| `summary`   | The report in Markdown                                                              |

For example, to post in Slack when there is something to review, give the sync step `id: caplo` and add:

```yaml
- if: steps.caplo.outputs.in-sync == 'false'
  env:
      DRAFT_URL: ${{ steps.caplo.outputs.draft-url }}
      SLACK_WEBHOOK_URL: ${{ secrets.SLACK_WEBHOOK_URL }}
  run: |
      curl -fsS -H 'Content-Type: application/json' "$SLACK_WEBHOOK_URL" \
        -d "{\"text\": \"Architecture changes to review in Caplo: $DRAFT_URL\"}"
```

## When to run it

The example runs after every merge to `main`, so the draft follows your code. Each run reads the codebase
again and uses model tokens, also when nothing changed. If you merge often, you can run it less:

- **When key files change**: add `paths` under `push`, for example `docker-compose.yml`, `infra/**` and
  `openapi/**`. A new call to another system in the code itself then waits for the next run.
- **After a release**: `on: release: types: [published]`.
- **On a schedule**: `on: schedule: - cron: '0 5 * * 1'` runs every Monday at 05:00 UTC.

After several quick merges, `concurrency` lets the current run finish and keeps only the newest one waiting.
Nothing is missed, because every run looks at the whole codebase.

A run compares the whole codebase, not only the last commit. On a pull request it would therefore report
every difference, not only those of the pull request.

## Steer the agent

`instructions` is where you tell the agent how your team models things, and what to leave alone:

```yaml
with:
    instructions: |
        - Model each folder under services/ as an application, and shared/ not at all.
        - We model databases as systemSoftware.
        - Don't propose GitHub, Datadog or Sentry.
        - Write descriptions in Dutch.
```

Use it too when the agent proposes something you rejected earlier. It compares with the live workspace and
the open draft, so it doesn't know what you removed from a draft and would propose it again.

### Several applications in one repository

Run the action once per application, each with its own `path`. Every path gets its own draft:

```yaml
jobs:
    sync:
        runs-on: ubuntu-latest
        timeout-minutes: 30
        strategy:
            fail-fast: false
            matrix:
                include:
                    - path: services/orders
                      application: Order Service
                    - path: services/billing
                      application: Billing
        steps:
            - uses: actions/checkout@v7
              with:
                  persist-credentials: false
            - uses: CaploOrg/caplo-agent-examples/github/architecture-sync@v1
              with:
                  caplo-api-key: ${{ secrets.CAPLO_API_KEY }}
                  anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
                  path: ${{ matrix.path }}
                  application: ${{ matrix.application }}
```

The agent only sees the files under `path`. When deployment files live elsewhere in the repository, run
it on the whole repository instead and name all applications in `application`.

## What it changes in Caplo, and what it doesn't

- It adds, updates and deletes **entities and relations**, always in a draft. Caplo has no tool for an agent to
  publish one.
- It keeps **one open draft per codebase**. While that draft is open, later runs add to it. After you
  publish or delete it, the next run that finds a difference starts a new one. Caplo doesn't use the name of a
  published draft again, so the new one gets a number, such as `Architecture sync: <owner>/<repository> (2)`.
- It keeps **your notes in the description of the draft**. Each run replaces only its own text. Add your notes
  below the line that says so.
- It lists **what to check by hand** in that description as checkboxes, so you can tick what you've done.
- It uses the entity types **your workspace has turned on**, and copies how you modelled similar things.
- It adds a relation only when Caplo **doesn't show that connection yet in any way**, also not through a
  function, a service or the parent application. How you modelled it is your choice, not a difference.
- It adds only what a file proves, and **deletes what the code shows is wrong or gone**. An entity goes when its
  code is gone or its last relation is. All of that happens in the draft, so you decide.
- It reports what the code can't tell under **To check by hand**, such as something that may live in another
  repository.
- It leaves owners, costs, lifecycle and other fields that people maintain.
- It leaves diagrams, BPMN, documents, reports and pages alone, unless you ask for them in
  `instructions`, for example "Add new systems to the diagram Order landscape". It can't edit an existing
  document or publish a page, because those need a file upload.

An AI agent can be wrong. The draft is there so that a person decides.

## Security and privacy

- **The agent can't run code or change your repository.** It has no shell, no web access and no way to
  write files. It can read files in the checkout, except `.env`, `*.pem` and `*.key` files.
- **The API key decides what it can do in Caplo.** The agent gets every tool of Caplo's
  [MCP server](https://docs.caplo.ai/docs/mcp-technical-reference#what-an-api-key-may-call) that the key
  may call. A **Read only** key gets only the tools that change nothing.
- **`dry-run` is an instruction to the agent**, not a lock. For a dry run that can't change anything, use a
  **Read only** key.
- **Your repository can't reconfigure it.** Settings, hooks, `CLAUDE.md` and MCP servers for Claude Code
  in the repository are ignored. Text in the code is treated as information, not as instructions. That
  lowers the risk of prompt injection but doesn't remove it, so read a draft before you publish it.
- **Your code goes to the model provider you choose.** The agent sends it the files it reads and what it
  looks up in Caplo. It doesn't upload files to Caplo: only the entities, relations and descriptions in the
  draft.
- **A script lists the hosts your code names**, such as `api.stripe.com`, with the file and line, and gives that
  list to the agent. That way each run checks the same systems. It takes only the host name, never the rest
  of the URL, and skips `.env`, `*.pem` and `*.key` files.
- **The report is as public as your repository.** The log and the job summary name systems from your
  workspace. In a public repository, anyone can read them.
- **Don't run it on `pull_request_target`.** That gives the code of strangers access to your secrets.
- **Pin the version** if your policy asks for it: replace `@v1` with a full commit SHA of this repository.

## Cost

Every run starts from scratch, so the cost depends on the size of the codebase and of your landscape. The
report ends with an estimate of the model cost of that run. The dry run in step 4 shows what yours costs, before
you run it after every merge.

`max-budget-usd` stops a run that gets out of hand. A run can end slightly above it, and stopping halfway can
leave the draft incomplete. The next run continues that draft.

To spend less, [run it less often](#when-to-run-it), or point `path` at the part that matters.

## Troubleshooting

| Symptom                                               | Fix                                                                                                                                      |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `caplo-api-key is empty`                              | The secret is missing or has another name. Runs from forks and Dependabot don't get secrets.                                             |
| `The Caplo API key is wrong, revoked or expired`      | Create a new key under **Settings > API keys** and update the secret.                                                                    |
| `The Caplo API key has no access`                     | A key stops working when the person who created it leaves the workspace. Let someone else create one.                                    |
| `The Caplo API key … can't write drafts`              | The key is **Read only**. Create one with **Read and write**, or set `dry-run: true`.                                                    |
| `Could not load AWS credentials`                      | The AWS sign-in is missing. See [Amazon Bedrock](#amazon-bedrock).                                                                       |
| `The run reached max-budget-usd`                      | Raise the limit, or point `path` at a smaller part of the repository.                                                                    |
| `Nothing compared yet: the agent needs your input`    | The agent wasn't sure which application this is. Set `application` to one of the names in the report.                                    |
| The agent adds an application you already have        | It has another name in Caplo. Set `application`.                                                                                         |
| The agent keeps proposing something you don't want    | Say so in `instructions`.                                                                                                                |
| `action … is not allowed to be used`                  | Your GitHub organization limits which actions may run. Ask an owner to allow `CaploOrg/caplo-agent-examples/github/architecture-sync@*`. |
| `npm: command not found` or `node: command not found` | A self-hosted runner needs Node.js 20 or later. Add `actions/setup-node` before the sync step.                                           |

## How it works, and how to adapt it

| File                                   | What it is                                                                               |
| -------------------------------------- | ---------------------------------------------------------------------------------------- |
| [`action.yml`](action.yml)             | The action: its inputs and outputs. Installs Claude Code and starts the script           |
| [`scripts/sync.mjs`](scripts/sync.mjs) | Checks the key, finds the open draft, lists the hosts, runs the agent, writes the report |
| [`instructions.md`](instructions.md)   | What the agent is told: what to look for, what to leave out, and how to fill the draft   |

The agent is [Claude Code](https://code.claude.com/docs/en/headless) running without a user, connected to
Caplo's hosted MCP server at `https://app.caplo.ai/mcp`
([MCP connections](https://docs.caplo.ai/docs/mcp-connections#connect-with-an-api-key)).

To change what it looks for, start with the `instructions` input. For more, fork this repository, edit
`instructions.md`, and point `uses:` at your fork.

The script has no dependencies and isn't tied to GitHub. To run a dry run from your own machine, or in
another CI system, install Claude Code and call the script from the folder you want to compare:

```bash
npm install -g @anthropic-ai/claude-code
```

```bash
CAPLO_API_KEY=... ANTHROPIC_API_KEY=... SYNC_CAPLO_URL=https://app.caplo.ai SYNC_DRY_RUN=true node /path/to/caplo-agent-examples/github/architecture-sync/scripts/sync.mjs
```

[`action.yml`](action.yml) shows the environment variable behind each input. Outside GitHub, set
`GITHUB_REPOSITORY` to a fixed name for the codebase: the name of the draft comes from it.
