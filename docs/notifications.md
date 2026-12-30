# Notifications

[Documentation](README.md) · [Project](../README.md)

## Notifications

With notifications enabled on a device, wherdr sends a Web Push when an agent **needs you** (its
terminal becomes blocked, or errors) or has **finished** (it goes from working to idle or done).
These come from herdr-core's events, with herdr-app's rules: nothing for a sub-agent (a terminal
with a parent), at most one push per terminal, turn and kind, only if the state still holds after
a short settle, and none for an agent currently on screen. Details in
[herdr-core › Notifications](core.md#notifications).

**Do not disturb** (top of Settings → Notifications) stops automatic alerts, for this device or for all
devices, for 1 hour, until 8 am or until turned back on. The server applies it before sending and
keeps it across restarts (`data/quiet.json` for all devices). While it is on, the agent list
shows one line, “Notifications silenced until 08:00”, that opens these settings (a crossed-out bell
under the counters when the list is collapsed).

**Private notifications** (Settings → Notifications, off by default) makes automatic alerts and
the test notification say only “wherdr · An agent needs you”: no message, question, task or
terminal title, link or project name. A tap opens the app home. It applies to every device
(`privateNotifications` in `settings.json`). With this setting off, an alert may show a short
question or command, a task or conversation title, or a reason on the lock screen.

On Android, the status bar shows wherdr's mark in one colour (`/icons/badge-96.png`), and the
notification itself keeps the app icon. Android draws only that image's transparency, so a
replacement in `BRANDING_DIR` (`icons/badge-96.png`) must be white on transparent. A device that
already gets notifications takes a new image with the app's next update, without enabling them again.

Automatic alerts follow the notification rules: decisions of types switched off or projects
whose coordinator is muted do not push. An alert about an unresponsive coordinator follows
that coordinator's exception, like an agent's push. New decisions have separate alerts, not a
shared summary. A task's alert opens its To do tab; a workflow proposal opens its review.

One thing sends one push. A task that waits for you tells it itself: its agent's own push is left
out. To know, the finish of a worker or reviewer is held 90 seconds, longer while its question is
left to its coordinator; the switches count as they are when it is sent. It is dropped when a push
about its task went out, before or after it, for what that same turn handed over or still asks; not when
that push was switched off or reached no device. The server logs the notification
tag and number of devices reached, not its title or body.

## A default and exceptions

Settings → Notifications stores one policy, synchronized across devices
(`notificationRules` in `settings.json`): **a default for everything, and
exceptions to that default**. Each is one of three:

- **None**: no push of the types below.
- **All**: a push for all of them.
- **Custom** (the default): a push for the types you switch on. Its switches show right under
  the choice, and are kept while you are on None or All. All off or all on, it stays Custom.

| Type | Sent when | Custom, at first |
|---|---|---|
| **Agent requests** | a question, a permission, a login, an agent error or another action only you can take; a coordinator's proposal; a coordinator, woken or not, whose last message has a card to answer (once while that question stays open, until you write to it) | on |
| **A task is ready for you** | a step waits for your button (review, approve, merge), or for your choice after failed reviews | on |
| **Stuck tasks and unresponsive coordinators** | a task stopped, stalled, failed an action or passed its time limit; its plan lines were not ticked; a coordinator does not answer | on |
| **Conversation finishes and replies** | your own agents finish; Alfred or a coordinator replies, once per message you send it | on |
| **A task's worker or reviewer finished** | each time one ends its turn | off |
| **An automation or scheduled run finished** | an agent of a task an automation added; a coordinator's turn started by wherdr or another agent | off |

Settings saved before this keep sending the same pushes: with everything off they are None, with
everything on All, and any other choice is Custom with the same types on.

The screen reads top to bottom:

1. **Do not disturb** pauses automatic alerts regardless of the default or exceptions. You can
   still send an example or test.
2. **Default (applies to everything)**: None, All or Custom, one line that says what it does
   now, and the switches while it is Custom. Use **Send example** under any switch, or
   **Show notification examples** under None or All.
3. **Exceptions**: **Add an exception** picks an agent conversation, with its own None, All or
   Custom (an agent's has one switch for its finish, whatever it works for);
   removing one goes back to the default. Right-click → **Notifications** on an agent sets its
   exception: None, All or Custom, **Mute for 1 hour / 8 hours** and **Follow the default**.
   Alfred's or a project coordinator's exception belongs to the coordinator, not its
   conversation: it is listed under its current name (**Alfred**, **SHOP coordinator**) and
   still applies after a restart or on another machine. Coordinator exceptions saved by older
   versions move to Alfred (the main coordinator) or to their project's coordinator; those of
   a machine coordinator or a removed project are dropped, since nothing can match them. An
   exception on a machine wherdr no longer knows shows **Unknown machine**.
4. **This device's notifications** only asks this browser or phone for permission to
   show push notifications, and shows whether it is allowed, blocked or not asked yet.
   While this device has no subscription, the card comes first in the section with one
   main button, **Enable notifications**; once on, it goes back to the end with **Send a test
   notification**.
   Below it, every registered device is listed with the result of the last push sent to it:
   delivered, expired (404/410: the browser dropped the subscription), rejected (401/403),
   push service unreachable, or failed with its HTTP status. Each device keeps its own result,
   so one device's success never hides another's failure. An expired device is no longer
   tried; **Remove** forgets it (otherwise it goes away on its own after 30 days). Only the
   time, the class and the status code are stored in `data/push.json`, never the push
   service's response.

An open conversation suppresses its automatic alerts on **every** device while the page is visible,
focused and recently used (within two minutes). A WebSocket heartbeat renews a
30-second lease every 10 seconds. Hiding, closing, losing the connection or leaving
an idle tab stops renewing it; push resumes when the last lease expires. The global
Do not disturb setting and notification deduplication still apply.

### Send an example

Each of the six types has **Send example** under the default. It uses made-up details and the
same wording as a real alert. It goes to every subscribed device even when that type is off,
Do not disturb is on or a conversation is open. It opens **Settings → Notifications**, never
changes a task or conversation, and never replaces or counts as a real alert.

The notification's second line starts with **Example**, including under Private notifications,
when it says only “wherdr · Example: An agent needs you”. The result beside the button shows
how many devices accepted the example, any failures, or that no subscribed device is available.
In the demo, no devices are subscribed and nothing is sent.

The signed-in app sends `POST /api/push/example` with `{"type":"ask"}` (or `review`, `stuck`,
`finished`, `task-finished` or `scheduled`). It receives accepted and failed delivery counts,
such as `{"sent":2,"failed":0}`. Both zero means no eligible subscriptions. Sending is rate
limited (`429`), and returns an error if Web Push is unavailable.

## Keeping the notification tray current

On Android Chrome, opening or returning to wherdr checks for stale alerts. If you open a task
update or read a conversation in wherdr, its matching alert can clear on this device even if
you did not tap the notification, answer the request, or change the task's status. A task
agent's question counts as viewed in its conversation as well as in the task. Opening
the app or looking at a list does not count as viewing an update. Unrelated alerts and newer
requests you have not viewed stay in the tray.

New decisions stay separate. Badge count updates do not sound another alert or bring back a
dismissed one. A grouped notice already in the tray from an older version can still shrink
silently or clear as its decisions are viewed or resolved; it does not absorb new alerts.
A decision held back for now, of a type switched off or of a muted project is still open: its
alert stays. While projects are switched off, no decision alert clears.
Older alerts that wherdr cannot safely match to your current device and the exact update
are left alone.

When wherdr is closed, the tray can catch up the next time you open it or a legitimate push
arrives. An offline phone cannot confirm what changed, and wherdr does not send a push just
to clean up the tray. Chrome can show a generic notice for an already-in-flight push if
nothing else is showing.

## v2 only

In wherdr v2 on Herdr, wherdr also relays `herdr notification show` notices (as a passive Herdr
client). herdr-core has no such notices.
