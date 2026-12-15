# Caplo agent examples

Examples that connect your own AI agents to [Caplo](https://caplo.ai), the enterprise architecture
repository. Each example uses Caplo's hosted MCP server at `https://app.caplo.ai/mcp`. Every user
signs in with their own Caplo account and picks the workspace the agent works in. Changes the
agent makes go into a Caplo draft for review.

For the different ways to work with Caplo from AI agents and assistants, and which one fits, see
[Agent platforms](https://docs.caplo.ai/docs/agent-platforms) in the Caplo docs.

## Examples

| Example                                            | Platform              | What it is                                                                                                     |
| -------------------------------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------- |
| [`microsoft/m365-copilot`](microsoft/m365-copilot) | Microsoft 365 Copilot | A declarative agent whose only action is Caplo's MCP server. Provision it with the Agents Toolkit or as a zip. |

Examples are grouped by vendor: one folder per vendor, with one folder per example in it. Each
example has its own README with what it needs and the steps to set it up.

## Before you start

You need a Caplo account with access to the workspace the agent should use. How the MCP sign-in
works, and how to revoke a connection, is in
[MCP connections](https://docs.caplo.ai/docs/mcp-connections).

## Questions and problems

Open an issue in this repository. Leave out workspace data, tokens and IDs from your env files.
To report a security problem, see [SECURITY.md](SECURITY.md) instead.

## License

[Apache License 2.0](LICENSE)
