# Caplo agent for Microsoft 365 Copilot

A declarative agent for Microsoft 365 Copilot whose only action is Caplo's hosted MCP server. There
is no code to host: Copilot calls `/mcp` directly with each user's own Caplo OAuth token.

This folder is a Microsoft 365 Agents Toolkit project. One command registers the app in your
Microsoft 365 tenant, sets up sign-in and installs the agent in Copilot. A separate script builds
the same agent as a zip, for an admin to upload.

Before you start:

- Every user needs a Caplo account and access to Microsoft 365 Copilot Chat.
- Provisioning installs a custom app, so the Microsoft 365 account you provision with must be
  allowed to upload custom apps in your tenant. Ask your admin if it isn't.

## With or without SharePoint

The agent always has Caplo, web search and the code interpreter. It can also search SharePoint and
OneDrive, if your licences allow it. One setting in the env file chooses
([step 2](#2-create-the-env-file)); provisioning and the zip both follow it.

|                | Without SharePoint (default)               | With SharePoint                                                                                 |
| -------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Setting        | `ENABLE_SHAREPOINT=false`                  | `ENABLE_SHAREPOINT=true`                                                                        |
| Who can use it | Every user with Microsoft 365 Copilot Chat | Only where every user has a Microsoft 365 Copilot licence, or pay-as-you-go billing is on       |
| What it adds   |                                            | Searches the SharePoint and OneDrive files each user can already open, such as solution designs |

Microsoft checks the licence for the agent as a whole. Users who don't have it can't use the agent at
all, and in a tenant without licences Microsoft refuses to install it. So choose **With
SharePoint** only when it holds for everyone who should use the agent.

To change your choice later, change the setting, bump `TEAMS_APP_VERSION` and provision again (or
build the zip again).

| File                                  | What it is                                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `m365agents.yml`                      | Provisioning steps for `wiqd plugin provision` (or the Agents Toolkit in VS Code)                |
| `appPackage/manifest.json`            | Microsoft 365 app manifest (v1.24) with one declarative agent                                    |
| `appPackage/declarativeAgent.json`    | The agent (manifest v1.7): name, conversation starters, web search, code interpreter, one action |
| `appPackage/instruction.txt`          | The agent's instructions                                                                         |
| `appPackage/ai-plugin.json`           | Plugin manifest v2.4 with one `RemoteMCPServer` runtime                                          |
| `appPackage/color.png`, `outline.png` | Icons (192×192 colour, 32×32 white on transparent)                                               |
| `env/.env.example`                    | The settings per environment; copy to `env/.env.<env>` (gitignored)                              |
| `optional/sharepoint/`                | SharePoint and OneDrive: capability and instructions, added with `ENABLE_SHAREPOINT=true`        |
| `scripts/build.mjs`                   | Adds the optional capabilities for provisioning (`--stage`) and builds the zip                   |

Tools are discovered at run time (`"functions": []`, `"run_for_functions": ["*"]`, no
`mcp_tool_description`). New or changed Caplo MCP tools reach Copilot without a new package;
Microsoft checks them before they're used.

## 1. Install wiqd and sign in

Work IQ Dev Tools (`wiqd`) runs the steps in `m365agents.yml`. It needs Node.js 24.15 or later.

```bash
npm install -g @microsoft/wiqd
```

```bash
wiqd auth login --interactive
```

```bash
wiqd auth status
```

`wiqd auth status` should show the tenant the agent is for. Microsoft's installer
(`curl -fsSL https://aka.ms/wiqd/install.sh | bash`) also installs a VS Code extension and plugins
for the Claude and Copilot apps it finds; the npm package is only the CLI.

The Agents Toolkit in VS Code reads the same `m365agents.yml`: open this folder and provision from
there instead. This README was written against wiqd.

## 2. Create the env file

The commands from here on run in this folder. From the root of the repository:

```bash
cd microsoft/m365-copilot
```

```bash
cp env/.env.example env/.env.prod
```

The defaults point at Caplo's hosted service. Leave `TEAMS_APP_ID`, `CAPLO_MCP_AUTH_ID`,
`M365_TITLE_ID`, `M365_APP_ID` and `SHARE_LINK` empty: provisioning writes them into this file.
Keep the file afterwards. It isn't in the repository, and without it the next provisioning run
creates a second app and a second sign-in registration.

Set `ENABLE_SHAREPOINT` to `true` or `false`, as chosen in
[With or without SharePoint](#with-or-without-sharepoint).

`AGENT_SCOPE=shared` installs the agent so you can share it with colleagues (provisioning writes the
link to `SHARE_LINK`). `personal` installs it for you only.

## 3. Provision

Check the project offline first, then provision:

```bash
wiqd plugin validate --mode source --env prod
```

```bash
wiqd plugin provision --env prod
```

Provisioning runs these steps from `m365agents.yml`:

1. **`script`** runs `node scripts/build.mjs prod --stage`. It copies `appPackage/` to
   `build/appPackage.prod/` and, with `ENABLE_SHAREPOINT=true`, adds the SharePoint capability and
   its instructions from `optional/sharepoint/`.
2. **`teamsApp/create`** registers the app in the Teams Developer Portal, or reuses the one in
   `TEAMS_APP_ID`.
3. **`dcr/register`** sets up sign-in, unless `CAPLO_MCP_AUTH_ID` already has a value. Microsoft
   reads `https://app.caplo.ai/.well-known/oauth-protected-resource`, finds Caplo's authorization
   server, registers an OAuth client there on its own (dynamic client registration, RFC 7591) and
   stores it as an **auth config** in its Enterprise token store. `ai-plugin.json` names that
   config by ID (`reference_id`, from `CAPLO_MCP_AUTH_ID`). The config holds no user data: each
   user still signs in to Caplo themselves. It's registered for any app and any tenant (`AnyApp`,
   `AnyTenant`), so the zip from [step 4](#4-build-a-zip-optional) also works in another tenant,
   for example a test tenant.
4. **`teamsApp/zipAppPackage`**, **`validateAppPackage`** and **`update`** build the package from
   `build/appPackage.prod/` into `build/provision/`, check it and upload it to the app.
5. **`copilotAgent/publish`** installs the agent in Copilot with `AGENT_SCOPE`.

Then open Microsoft 365 Copilot, pick **Caplo** from the agents and ask something, for example
"Which applications support the order process?". The first tool call shows a sign-in button. It
opens Caplo's consent screen, where the user signs in, picks a workspace and approves. Copilot
stores and refreshes that user's token from then on.

To update the agent, change the files, bump `TEAMS_APP_VERSION` (1.0.0 → 1.0.1) and provision
again. The app and auth config are reused.

Two things to know about this sign-in setup:

- The Caplo consent screen shows the client name that Microsoft registers.
- Microsoft doesn't document how to rotate or delete an auth config made this way. The Teams
  Developer Portal, where registrations are deleted, doesn't support dynamic registration.

## 4. Build a zip (optional)

The zip is the same agent as a file, for an admin to upload or to install by hand. Build it after
provisioning, from the same env file, so it carries the app ID and auth config that provisioning
wrote:

```bash
node scripts/build.mjs prod
```

This writes `build/caplo-copilot-prod.zip`, with or without SharePoint as `ENABLE_SHAREPOINT` in
the env file says.

Where it goes:

- **Through an admin:** an admin uploads the zip as a custom app in the Microsoft 365 admin center
  and makes it available to users.
- **By hand:** in the Teams Developer Portal, **Apps > Import app**, or in Teams, **Apps > Manage
  your apps > Upload an app > Upload a custom app**.

The zip has the same app ID as the provisioned app, so uploading it in the same tenant replaces
that app's package: bump `TEAMS_APP_VERSION` first.

## Behaviour and limits

- Every user works as themselves in one Caplo workspace: the one they picked on the consent
  screen. The binding is per user and OAuth client, so Copilot's workspace is independent of the
  one Cursor or Claude Code uses.
- To switch workspace, revoke the connection in Caplo under **Settings > MCP connections**, then
  sign out of Caplo in Copilot (chat settings, **Agents**) and sign in again.
- Writes go into drafts, as for every MCP client. The agent can't publish.
- **Think deeper** by default (`behavior_overrides.default_response_mode`): Copilot answers in
  reasoning mode, which is slower. Users can switch to **Quick response** or **Auto** in Copilot's
  model selector. The model itself is Copilot's: a declarative agent can't choose one.
- **Web search** (`WebSearch`, all sites): Copilot searches Bing and grounds answers in the
  results, for example a vendor's end-of-support date. It's search, not browsing: Microsoft doesn't
  document reading a specific URL, and there is no web fetch capability for declarative agents. An
  admin can turn web search off for Copilot in the Cloud Policy service ("Allow web search in
  Copilot"). Add `"sites"` (up to four URLs) to limit it.
- **Code interpreter** (`CodeInterpreter`): a Python sandbox that reads files the user uploads
  (Excel, CSV, Word, PDF) and produces files to download. Its files last for the session only.
  Every Copilot Chat user gets it, licensed or not. Useful for "add the applications in this
  spreadsheet to a draft": it reads the rows and the agent passes them to `create_entities`.
- **SharePoint and OneDrive** (`OneDriveAndSharePoint`, unscoped, **off by default**): Copilot
  searches the files each user can already open, for example architecture decision records and
  solution designs, and the agent turns what it finds into draft changes. It needs a Microsoft 365
  Copilot licence or pay-as-you-go billing (see
  [With or without SharePoint](#with-or-without-sharepoint)). With `ENABLE_SHAREPOINT=true`, the
  build script adds the capability and its instructions from `optional/sharepoint/`, for
  provisioning and for the zip. To limit it to your architecture site, add
  `"items_by_url": [{ "url": "https://<tenant>.sharepoint.com/sites/<site>" }]` to
  `optional/sharepoint/capability.json`.
- Web pages and files plus write tools invite prompt injection. The instructions treat their text as
  information, never as a reason to change Caplo. Writes land in drafts and deletes need
  confirmation.
- Copilot has no file system that Caplo can reach: the code interpreter can't download Caplo's files
  or POST to an upload URL. So editing an existing document (`create_document_upload`) and
  publishing a page (`create_page_upload`) don't work. A short new document can still be created
  with Markdown passed to `persist_document`. The instructions tell the agent so.

## Troubleshooting

| Symptom                                                              | Fix                                                                                                                                                                 |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install fails with "you need a Microsoft 365 Copilot licence"        | The agent has SharePoint (`ENABLE_SHAREPOINT=true`) in a tenant without licences. Set it to `false`, bump `TEAMS_APP_VERSION` and provision or build the zip again. |
| `build.mjs` says `TEAMS_APP_ID` or `CAPLO_MCP_AUTH_ID` is empty      | Provision that environment first; the zip uses the IDs provisioning writes.                                                                                         |
| A second Caplo app or auth config appeared                           | The env file was lost or the IDs were cleared. Put the old IDs back from the earlier file, or remove the extra app.                                                 |
| Sign-in fails at the token step with `invalid authentication method` | Contact Caplo support.                                                                                                                                              |
| "This MCP connection was revoked" or "has no Caplo workspace"        | Revoke the connection in Caplo **Settings > MCP connections**, then sign out of Caplo in Copilot and sign in again.                                                 |

## References

- [Build a plugin for a declarative agent from an MCP server](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/build-mcp-plugins)
- [Plugin manifest v2.4](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/plugin-manifest-2.4)
- [Dynamic tool discovery](https://learn.microsoft.com/microsoft-365/copilot/extensibility/plugin-dynamic-tool-discovery)
- [OAuth for plugins](https://learn.microsoft.com/microsoft-365/copilot/extensibility/plugin-authentication-oauth)
- [Dynamic client registration](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/plugin-authentication-dynamic-client-registration)
- [Work IQ Dev Tools CLI reference](https://microsoft.github.io/wiqd/cli/reference/)
