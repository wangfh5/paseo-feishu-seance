# paseo-feishu-seance

**Hold a séance for a running [Paseo](https://paseo.sh) agent.** One keystroke channels the session you are watching into a Feishu (Lark) bot — the agent's spirit descends into the chat (降灵), and you keep the conversation going from your phone while away from your desk. Its replies arrive in Feishu as rendered Markdown cards; messages you send the bot possess the session as prompts. When you are back, one tap on the composer pill sends the spirit home (归位).

> The Paseo plugin API is experimental. Requires Paseo **0.14.0** or newer; tested on 0.14.0.

## In action

**Start a séance from the command palette.** Open the agent you want to take with you and choose "通灵到飞书 (Feishu séance)" under ⌘K.

<img src="docs/images/command-palette.png" alt="Paseo command palette with the 通灵到飞书 (Feishu séance) command in the feishu-seance group" width="560">

**Keep talking from Feishu.** The bot announces each séance and 归位 in your private chat. Messages you send it go to the agent as prompts, and the agent's reply comes back as a Markdown card.

![Feishu private chat: séance confirmations, a message sent from Feishu, its delivery receipt, and the agent's reply card](docs/images/feishu-chat.png)

**See which session is channeled.** A "通灵中" pill sits above the channeled session's composer. Tap it to end the séance (归位).

<img src="docs/images/composer-pill.png" alt="The 通灵中 composer pill with its 通灵中，点击归位 tooltip" width="480">

Screenshots captured from the Paseo desktop app and Feishu on macOS.

## What it does

- **降灵 / Channel**: **⌘K** → "通灵到飞书 (Feishu séance)" channels the focused agent. No window opens; the bot confirms in Feishu, and a "通灵中" pill appears above that session's composer. The pill shows up **only** on the channeled session — it is the occupancy indicator and one-tap 归位 (unbind). Unbound sessions carry no UI at all.
- **Outbound**: assistant messages are accumulated per turn and pushed to Feishu as a Card JSON 2.0 markdown card when the turn completes. Permission requests and turn failures are pushed as notifications.
- **Inbound**: plain text, images, and rich-text/image-mixed (`post`) messages sent to the bot are forwarded to the channeled agent via `send(text, { images })`. A message arriving mid-turn **interrupts** the running turn (same semantics as typing in the desktop client; client-side queueing is a UI feature the plugin bypasses). `/status` reports the current channel.
- **Dry-run mode**: without a Feishu config file, everything works except actual delivery — outbound messages go to the plugin log (`paseo plugin logs feishu-seance`).

## Security model (read this)

The bot is a **remote prompt channel into your machine**. Anyone whose messages reach the bot can drive the channeled agent with the agent's own permissions.

- Inbound messages are accepted only from `allowedChatIds` in the config. Keep it to your own private chat with the bot.
- Paseo plugin backend code runs unsandboxed on the daemon machine. `appSecret` never leaves the daemon side.

## Feishu app setup

You need a self-built (企业自建) Feishu app:

1. [open.feishu.cn](https://open.feishu.cn) → Developer console → create an enterprise self-built app. Note the **App ID** and **App Secret**.
2. Add the **Bot** capability.
3. Permissions: `im:message`, `im:message:send_as_bot`.
4. Event subscription: choose **long connection** (使用长连接接收事件) — no public webhook needed — and subscribe to `im.message.receive_v1`.
5. Create a version and publish (may require tenant admin approval).
6. In the Feishu client, open a private chat with the bot and send any message once.

The `chatId` of that private chat is not shown in the client UI. Bootstrap trick: set `chatId` to a dummy value, reload the plugin, start a séance (the long connection is only held while channeled), send the bot a message, and read the real `oc_...` id from `paseo plugin logs feishu-seance` (`rejected message from non-whitelisted chat: oc_...`).

## Install

```bash
paseo plugin add wangfh5/feishu-seance
```

The install runs `npm ci --omit=dev --ignore-scripts` in the plugin checkout to fetch the Feishu SDK from the lockfile. To work on a local checkout instead:

```bash
git clone https://github.com/wangfh5/paseo-feishu-seance.git && cd paseo-feishu-seance
npm install
npm run typecheck
paseo plugin add /absolute/path/to/paseo-feishu-seance
```

Then create `~/.paseo/feishu-seance.config.json` from [feishu-seance.config.example.json](feishu-seance.config.example.json) (the legacy name `feishu-relay.config.json` is still read as a fallback):

| Field | Meaning |
| --- | --- |
| `appId` / `appSecret` | Feishu app credentials |
| `chatId` | Outbound target chat (your private chat with the bot) |
| `allowedChatIds` | Inbound whitelist; defaults to `[chatId]` |

Only a missing file starts the plugin in dry-run mode. If the file is unreadable, malformed, or missing a required string, startup reports the path and the problem. Check that `allowedChatIds` is an array of non-empty strings. Omit it to accept the target chat only, or set it to `[]` to reject all inbound messages. Correct any errors before reloading.

Reload after changing the config: `paseo plugin reload feishu-seance`.

## Usage

1. Open an agent tab, **⌘K** → "通灵到飞书 (Feishu séance)". The bot confirms in Feishu (🔮 已降灵), and the "通灵中" pill appears on that session.
2. Every completed turn is pushed to Feishu as a card. If a turn fails or is interrupted, the text written so far is pushed too, marked ❌ or ⏹️.
3. Reply in Feishu to steer the agent. Send `/help` to see the available commands or `/status` to check the current channel. Both work without interrupting a turn. Other slash commands and messages with images still go to the agent.
4. Tap the pill to 归位, close/archive the channeled session, or channel another session to move the séance. Archiving the session (closing its window) also 归位 and the bot confirms in Feishu.

Send `/stop` in the configured private chat to interrupt the current turn and stay connected. This needs the `paseo` CLI on the daemon's PATH.

Send `/sessions` there to list the sessions in the current workspace, most recently used first (`/sessions all` includes subagents), and `/switch <id>` to move the séance to one of them. The first few characters of the ID are enough. The previous agent keeps running.

### Multiple daemons

You can install the plugin on several daemons with the same bot. Feishu's long connection is **cluster mode, not broadcast**: when several clients share one app, each inbound event is delivered to a *random* one of them. The plugin therefore only holds a connection while channeled (降灵) — an idle daemon stays offline and can no longer swallow prompts meant for the channeled one. Channeling a session on another daemon takes over: the bot's latest 🔮 已降灵 announcement (sent as plain text) marks the current séance, and a daemon that finds a newer announcement than its own yields — it 归位s and drops its connection. It checks every two minutes and before forwarding each message; a message Feishu hands to the superseded daemon in between is left unacknowledged, so Feishu redelivers it to the current séance, usually in about 20 seconds. Resend only if neither ✅ 已送达 nor a command reply appears. A séance bound before this check existed does not yield until you channel it again.

## Known limitations

- After a plugin reload or daemon restart, the timeline and archive watches are rebuilt lazily on the first RPC (the pill's sync loop triggers it within 5 s; re-channeling works too). Turns completed in that gap are not pushed.
- The bot is offline while nothing is channeled (the long connection is only held during a séance): messages sent then, including `/help` and `/status`, get no reply.
- Feishu's long connection is at-least-once: events not acked (e.g. while the plugin was wedged) are redelivered later. The plugin drops repeats by `message_id`, but only in memory: after a reload or restart, a message handled before it can still arrive again, and a stale unhandled one can arrive as a fresh prompt.
- Permissions stay in Paseo by default. Unsupported requests, including incomplete plans, require the desktop client.
- Tool calls are counted, not detailed; very long replies are not split.

## Tests

Run `npm ci --ignore-scripts`, `npm run typecheck` and `npm test` with Node.js 22.18+ to check the command handlers offline.

## Optional approval cards

Keep `allowMobileApprovals` off unless the configured chat is your own private conversation. Anyone with access to that chat can respond to eligible tool requests if you enable it.

Subscribe to the **card interaction callback** (`card.action.trigger`) using the long connection in Feishu's Events and Callbacks settings, and publish the change. Set `"allowMobileApprovals": true`, reload the plugin and send a private message (for example, `/status`) so the plugin can verify your Feishu identity.

For ordinary tool requests the card shows **允许一次** (allow once) and **拒绝** (deny with an optional reason). Codex command and file requests also offer **拒绝并取消** (cancel). How a reason is used depends on the provider. The card may include the command, working directory and request description. Review unclear requests in Paseo.

**Provider-defined actions** require both `allowMobileApprovals` and `allowProviderActions` to be true. This additional setting can expose lasting permissions such as OpenCode's *Always allow*. It also enables plan review when the provider includes the full plan and actions. The card preserves the original choices and requires confirmation. Leave this setting off for one-time approvals only.

Use the original card within five minutes. Each card is tied to the verified operator, private chat, original message and current binding. Reloading invalidates pending cards. If the plugin cannot verify ownership, check the request in Paseo and re-channel the session.

## Optional question cards

Set `"allowMobileQuestions": true` independently of tool approvals. Use the same callback subscription and private-message setup above. Each pending request gets a separate card. You can answer or skip them in any order. A single request containing several questions is submitted as one form. **跳过本组** dismisses the whole request. Optional questions may be left blank.

Select the visible options or type into **其他** when free text is allowed. Custom text replaces a single choice and supplements multiple selections. Secret, unsupported or oversized forms stay in Paseo.

## Dev notes (battle scars)

- Paseo bundles the server entry with esbuild (including `@larksuiteoapi/node-sdk`) and evaluates it in a scope without `__dirname`. The SDK reads `__dirname` while loading to find its own `package.json` for the User-Agent, so the plugin sets a placeholder `__dirname` and then lazily `require`s the SDK. An old config's `pluginDir` field is now ignored.
- Server code must not import `@getpaseo/client` at runtime, not even for types: Git installs skip devDependencies and the bundler fails to resolve it. Event types are derived from the plugin SDK instead.
- `assistant_message` stream events are provider-dependent: some providers send deltas, others cumulative text. Aggregation uses a prefix heuristic (new text starts with the buffered text → replace, else append).
- Feishu inbound is not just `text`: quoted messages and image+text mixes arrive as `post` (rich-text JSON). Images are downloaded via `im.message.resource` and forwarded base64-encoded.
- With a live WS client/subscription, the daemon's plugin stop can hang (`Stopping plugin` forever, queueing all later lifecycle commands). The contribution cleanup closes the WS client (`WSClient.close()`, public since lark SDK 1.73) and force-exits the subprocess as a belt-and-braces fallback.
- Plugin RPCs cannot be invoked from external scripts: the `@getpaseo/client` bundle validates outbound messages against an older embedded protocol schema that lacks `plugin.rpc.invoke.request`.

Similar projects worth stealing ideas from: [opencode-feishu](https://github.com/NeverMore93/opencode-feishu) (CardKit 2.0 streaming cards, card-button approvals), [pi-feishu-lark](https://github.com/AX1202/pi-feishu-lark), [dsh-bridge](https://github.com/wenbin-wb/dsh-bridge).

## License

[MIT](LICENSE)
