---
topic: Channels
order: 4
---

# Connect Slack and Discord channels

Zentra can post workspace updates to team channels in Slack and Discord using incoming webhooks. Zentra can only post to the channel you connect. It can’t read messages.

Only the workspace owner can connect, edit, pause, replace, or disconnect a channel. Up to 10 channels can be connected per workspace.

## Connect a Slack channel

1. In Zentra, open **Settings**, then **Integrations**.
2. Under **Slack and Discord**, press **Connect Slack** (or **Connect a channel**).
3. On Slack’s app page (`https://api.slack.com/apps`), create a small app and choose your Slack workspace.
4. Open **Incoming Webhooks**, turn them on, press **Add New Webhook to Workspace**, and choose the channel.
5. Copy the webhook address (it starts with `https://hooks.slack.com/services/`).
6. In Zentra, enter a channel name, paste the webhook address, and press **Send test message**.
7. Check Slack and confirm the test message arrived.
8. Choose which messages the channel should receive, then press **Turn on channel**.

Private channel? You must be a member. A Slack admin may need to approve the app.

## Connect a Discord channel

1. In Zentra, open **Settings**, then **Integrations**.
2. Under **Slack and Discord**, press **Connect Discord** (or **Connect a channel**).
3. In Discord, open **Server Settings**, then **Integrations**.
4. Select **Webhooks**, then **New Webhook**, and choose the channel.
5. Select **Copy Webhook URL** (it starts with `https://discord.com/api/webhooks/`).
6. In Zentra, enter a channel name, paste the webhook address, and press **Send test message**.
7. Check Discord and confirm the test message arrived.
8. Choose which messages the channel should receive, then press **Turn on channel**.

You need the **Manage Webhooks** permission in Discord.

> [!IMPORTANT]
> Treat a webhook address like a password. Zentra encrypts it and never shows the full address again.

## What Zentra sends

| Event | Default |
| --- | --- |
| A scan blocks a pull request | On |
| A security review is waiting | On |
| A security review has waited more than a day | On |
| A policy is published | On |
| An active policy is changed | Off |
| A policy is turned off | On |
| A policy ends soon | On |
| A policy waits for approval | Off |
| The GitHub connection breaks | On |
| The platform owner announces something | On |

### What leaves Zentra

- **Sent:** what happened, names (when **Include names** is on), and a link that requires a Zentra account.
- **Never sent:** policy text, code, file names, findings, evidence, email addresses, or secrets.

Everyone in the channel can read messages, including guests. Zentra can’t delete a message after it is posted. Turn off **Include names** if you want to leave out policy names, repository names, people’s names, and pull request numbers.

## Manage a channel

Open a channel from **Integrations** to change its settings:

- **Pause / Resume:** stop sending temporarily. Messages that happen while a channel is paused are not sent later.
- **Send test message:** check that the saved webhook still works.
- **Replace…:** enter a new webhook address. The old address keeps working until the new one passes a test and you confirm it arrived.
- **Disconnect…:** Zentra forgets the encrypted address and stops sending. Remove the webhook in Slack or Discord too if you no longer need it.

<details>
<summary>Common errors and fixes</summary>

- **This address belongs to Discord / Slack:** switch the **Service** choice at the top of the dialog to match the pasted address.
- **Webhook address no longer exists / channel is archived:** create a new webhook in Slack or Discord and use **Replace…** in Zentra.
- **Posting is not allowed:** ask a Slack or Discord admin to allow posting to that channel.
- **Too many test messages:** Zentra limits test messages to avoid spam. Wait a few minutes and try again.

</details>
