# Codex Chat Pins

A small VS Code extension that pins selected Codex chats in the official Codex
list for later follow-up. It moves chats into Codex's built-in pinned section,
so the Codex sidebar keeps them at the top of its own history.

The extension reads local conversation summaries through the Codex App Server.
It does not read credentials, submit prompts, start model turns, or store copies
of chat content.

## Requirements

- VS Code 1.96 or newer.
- Either `codex` on `PATH` or the official OpenAI Codex VS Code extension.

## Use

Open the right-hand Codex sidebar:

- Select the pin control in the Codex view title, or run **Codex: Pin Recent
  Chat** from the Command Palette.
- Choose a recent chat. Codex stores the pin and keeps that chat at the top of
  the **Pinned Chats** view beneath the official Codex sidebar.
- Select a pinned chat to open it in the regular Codex view.
- Use the inline unpin control beside a pinned chat, or run **Codex: Unpin
  Chat**, to remove a pin.
- The same actions are also available in the Codex webview context menu.

VS Code does not allow another extension to inject a button into each row of
OpenAI's private webview. The extension instead updates the native Codex pin
state that the official list already renders.

## Development

```bash
npm run check
```

Run the signed-in, read-only App Server probe with:

```bash
npm run test:integration
```

From the repository root, build and install this extension with:

```sh
npm ci
npm run package -- codex-chat-pins
node scripts/install.mjs codex-chat-pins
```

See the [repository installation guide](https://github.com/michaelterk/vscode_extensions#install) for profiles
and local/remote placement. Packages are stored in root `vsix/`.

Reload the VS Code window after installation. Diagnostics are written to the
`Codex Chat Pins` output channel without chat titles, previews, or messages.

The integration follows the official
[Codex App Server protocol](https://learn.chatgpt.com/docs/app-server), using
`thread/list`, `thread/section/move`, and `thread/read`.
