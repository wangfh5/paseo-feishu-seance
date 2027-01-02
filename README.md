# paseo-feishu-seance

**Hold a séance for a running [Paseo](https://paseo.sh) agent.** One keystroke channels the session you are watching into a Feishu (Lark) bot — the agent's spirit descends into the chat (降灵), and you keep the conversation going from your phone while away from your desk. Its replies arrive in Feishu as rendered Markdown cards; messages you send the bot possess the session as prompts. When you are back, one tap on the composer pill sends the spirit home (归位).

> The Paseo plugin API is experimental. Requires Paseo **0.14.0** or newer; last tested with Feishu on 0.22.3. On 0.23.2, the command, settings page, pill and session subscriptions were tested in an isolated daemon, without a Feishu chat.

## In action

**Connect Feishu by scanning a QR code.** Create a new app or choose one you have. This page also opens when you start a séance before connecting.

![The plugin's Feishu settings page before connecting, with buttons to create a new app or use an existing one](docs/images/connect.png)

**Start a séance from the command palette.** Open the agent you want to take with you and choose "通灵到飞书 (Feishu séance)" under ⌘K.

<img src="docs/images/command-palette.png" alt="Paseo command palette after searching for 飞书, with the 通灵到飞书 (Feishu séance) command" width="560">

**Keep talking from Feishu.** The bot announces each séance and 归位 in your private chat. Messages you send it go to the agent as prompts, and the agent's reply comes back as a Markdown card.

![Feishu private chat: a message sent from Feishu, its delivery receipt, and the agent's reply card](docs/images/feishu-chat.png)

**Control the séance with commands.** Send `/help` to see them: stop the current turn, list and switch sessions, or start a new one.

![The bot's /help reply in Feishu, listing /help, /stop, /status, /sessions, /switch and /new](docs/images/commands.png)

**See which session is channeled.** A "通灵中" pill sits above the channeled session's composer. Tap it to end the séance (归位).

<img src="docs/images/composer-pill.png" alt="The 通灵中 composer pill with its 通灵中，点击归位 tooltip" width="480">

Screenshots captured from the Paseo web app and Feishu on macOS.

## What it does

- **降灵 / Channel**: **⌘K** → "通灵到飞书 (Feishu séance)" channels the focused agent. No window opens; the bot confirms in Feishu, and a "通灵中" pill appears above that session's composer. The pill shows up **only** on the channeled session — it is the occupancy indicator and one-tap 归位 (unbind). Unbound sessions carry no UI at all.
- **Outbound**: assistant messages are accumulated per turn and pushed to Feishu as a Card JSON 2.0 markdown card when the turn completes. Permission requests and turn failures are pushed as notifications.
- **Inbound**: plain text, images, and rich-text/image-mixed (`post`) messages sent to the bot are forwarded to the channeled agent via `send(text, { images })`. A message arriving mid-turn **interrupts** the running turn (same semantics as typing in the desktop client; client-side queueing is a UI feature the plugin bypasses). `/status` reports the current channel.
- **Setup by QR code**: the plugin's settings page connects a Feishu app when you scan a code. Starting a séance before that opens the page instead.

## Security model (read this)

The bot is a **remote prompt channel into your machine**. Anyone whose messages reach the bot can drive the channeled agent with the agent's own permissions.

- An app connected by scanning takes messages only from the person who scanned, in their private chat with the bot.
- With a config file you wrote yourself, inbound messages are accepted only from `allowedChatIds` in the config. Keep it to your own private chat with the bot.
- Paseo plugin backend code runs unsandboxed on the daemon machine. `appSecret` never leaves the daemon side: it is not sent to the Paseo app or written to the log.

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

## Connect to Feishu

1. Open **Settings → Plugins → Feishu séance**, or press **⌘K** → "通灵到飞书 (Feishu séance)" on any agent, which opens the same page while nothing is connected.
2. Press **获取二维码**, scan the code with Feishu on your phone and confirm the new app. On the phone itself, open the link below the code instead.
3. The bot sends you a message, and the page shows **已连接**. No reload is needed. Only you, who scanned, can use the bot.

The page also sends a test message and disconnects. **断开** ends a running séance and deletes the credentials from this computer; the app stays in Feishu and can be connected again.

**A second computer, or an app you already have:** press **选择应用** instead, scan, and choose the app. Computers running this plugin can share one app when the same Feishu account scans on each, see [Multiple daemons](#multiple-daemons). Do not choose an app that Homebot Channels or another program uses: Feishu gives each message to one random connection, so messages would get lost. If the bot writes to you but never answers during a séance, open the app in the developer console and set event subscription to **long connection** (使用长连接接收事件); scanning cannot change that.

The app asks for these permissions and subscribes to `im.message.receive_v1`:

| Permission | Used for |
| --- | --- |
| `im:message:send_as_bot` | Sending replies and notifications |
| `im:message.p2p_msg:readonly` | Receiving what you write to the bot in the private chat |
| `im:message:readonly` | Reading the private chat to see whether another computer took over, and downloading images you send |

The credentials are stored in `~/.paseo/feishu-seance.config.json`, readable only by your user.

### Manual setup

If scanning does not work for you, for example because your organization does not allow it, set up a self-built (企业自建) Feishu app by hand:

1. [open.feishu.cn](https://open.feishu.cn) → Developer console → create an enterprise self-built app. Note the **App ID** and **App Secret**.
2. Add the **Bot** capability.
3. Permissions: the three in the table above.
4. Event subscription: choose **long connection** (使用长连接接收事件) — no public webhook needed — and subscribe to `im.message.receive_v1`.
5. Create a version and publish (may require tenant admin approval).
6. In the Feishu client, open a private chat with the bot and send any message once.

The `chatId` of that private chat is not shown in the client UI. Bootstrap trick: set `chatId` to a dummy value, reload the plugin, start a séance (the long connection is only held while channeled), send the bot a message, and read the real `oc_...` id from `paseo plugin logs feishu-seance` (`rejected message from non-whitelisted chat: oc_...`).

Then create `~/.paseo/feishu-seance.config.json` from [feishu-seance.config.example.json](feishu-seance.config.example.json) (the legacy name `feishu-relay.config.json` is still read as a fallback):

| Field | Meaning |
| --- | --- |
| `appId` / `appSecret` | Feishu app credentials |
| `chatId` | Outbound target chat (your private chat with the bot) |
| `allowedChatIds` | Inbound whitelist; defaults to `[chatId]` |

Set `FEISHU_SEANCE_CONFIG` to use another path.

A config file always wins over scanning: the settings page then shows the connection but never changes or deletes your file. To switch to scanning, move the file away and reload the plugin.

Without a file the plugin starts unconnected. If the file is unreadable, malformed, or missing a required string, startup reports the path and the problem. Check that `allowedChatIds` is an array of non-empty strings. Omit it to accept the target chat only, or set it to `[]` to reject all inbound messages. Correct any errors before reloading.

Reload after changing the config: `paseo plugin reload feishu-seance`.

## Usage

1. Open an agent tab, **⌘K** → "通灵到飞书 (Feishu séance)". The bot confirms in Feishu (🔮 已降灵), and the "通灵中" pill appears on that session.
2. Every completed turn is pushed to Feishu as a card. If a turn fails or is interrupted, the text written so far is pushed too, marked ❌ or ⏹️.
3. Reply in Feishu to steer the agent. Send `/help` to see the available commands or `/status` to check the current channel. Both work without interrupting a turn. Other slash commands and messages with images still go to the agent.
4. Tap the pill to 归位, close/archive the channeled session, or channel another session to move the séance. Archiving the session (closing its window) also 归位 and the bot confirms in Feishu.

Send `/stop` in the configured private chat to interrupt the current turn and stay connected. This needs the `paseo` CLI on the daemon's PATH.

Send `/sessions` there to list the sessions in the current workspace, most recently used first (`/sessions all` includes subagents), and `/switch <id>` to move the séance to one of them. The first few characters of the ID are enough. The previous agent keeps running.

Send `/new [title]` to start a blank agent in the same workspace and move the séance to it. It uses the current agent's model, permission mode and thinking level; its tools and environment are not copied. The optional title is a single line of up to 100 characters.

### Multiple daemons

You can install the plugin on several daemons with the same bot. Feishu's long connection is **cluster mode, not broadcast**: when several clients share one app, each inbound event is delivered to a *random* one of them. The plugin therefore only holds a connection while channeled (降灵) — an idle daemon stays offline and can no longer swallow prompts meant for the channeled one. Channeling a session on another daemon takes over: the bot's latest 🔮 已降灵 announcement (sent as plain text) marks the current séance, and a daemon that finds a newer announcement than its own yields — it 归位s and drops its connection. It checks every two minutes and before forwarding each message; a message Feishu hands to the superseded daemon in between is left unacknowledged, so Feishu redelivers it to the current séance, usually in about 20 seconds. Resend only if neither ✅ 已送达 nor a command reply appears. A séance bound before this check existed does not yield until you channel it again.

## Known limitations

- After a plugin reload or daemon restart, the timeline and archive watches are rebuilt lazily on the first RPC (the pill's sync loop triggers it within 5 s; re-channeling works too). Turns completed in that gap are not pushed.
- The bot is offline while nothing is channeled (the long connection is only held during a séance): messages sent then, including `/help` and `/status`, get no reply.
- Feishu's long connection is at-least-once: events not acked (e.g. while the plugin was wedged) are redelivered later. The plugin drops repeats by `message_id`, but only in memory: after a reload or restart, a message handled before it can still arrive again, and a stale unhandled one can arrive as a fresh prompt.
- Permission requests are push-only; approval still requires the desktop client.
- Images in a reply are not sent: a local one shows as `[图片]`, a web one as a link. If Feishu refuses a card, for example because it is too long or has too many tables, the reply arrives as plain text instead.
- Tool calls are counted, not detailed; very long replies are not split.

## Tests

Run `npm ci --ignore-scripts`, `npm run typecheck` and `npm test` with Node.js 22.18+ to check the command handlers and the Feishu setup offline.

## Dev notes (battle scars)

- Paseo bundles the server entry with esbuild (including `@larksuiteoapi/node-sdk`) and evaluates it in a scope without `__dirname`. The SDK reads `__dirname` while loading to find its own `package.json` for the User-Agent, so the plugin sets a placeholder `__dirname` and then lazily `require`s the SDK. An old config's `pluginDir` field is now ignored.
- Server code must not import `@getpaseo/client` at runtime, not even for types: Git installs skip devDependencies and the bundler fails to resolve it. Event types are derived from the plugin SDK instead.
- `assistant_message` stream events are provider-dependent: some providers send deltas, others cumulative text. Aggregation uses a prefix heuristic (new text starts with the buffered text → replace, else append).
- Feishu inbound is not just `text`: quoted messages and image+text mixes arrive as `post` (rich-text JSON). Images are downloaded via `im.message.resource` and forwarded base64-encoded.
- With a live WS client/subscription, the daemon's plugin stop can hang (`Stopping plugin` forever, queueing all later lifecycle commands). The contribution cleanup closes the WS client (`WSClient.close()`, public since lark SDK 1.73) and force-exits the subprocess as a belt-and-braces fallback.
- Since Paseo 0.23, the `paseo` an RPC handler receives stops working when the handler returns. Work that outlives the call, such as the séance's subscriptions, uses `server.paseo` instead (`server/lasting-paseo.ts`).
- Scripts can call the plugin's RPCs with `invokePluginRpc` from `@getpaseo/client`, for example `seance.status`.

Similar projects worth stealing ideas from: [opencode-feishu](https://github.com/NeverMore93/opencode-feishu) (CardKit 2.0 streaming cards, card-button approvals), [pi-feishu-lark](https://github.com/AX1202/pi-feishu-lark), [dsh-bridge](https://github.com/wenbin-wb/dsh-bridge).

## License

[MIT](LICENSE)
