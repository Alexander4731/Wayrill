# Join a Pool

**Preview. Pool is not ready for production use.** Only accept an invitation from someone you trust to supply your routing settings. Keep the invitation private. It contains the key for your delivery. A regular server subscription belongs in [Stash](stash.md).

If this PC already has a working graph, [back it up](backups.md) first. Pool can change which servers receive your traffic, how names are resolved and which apps follow each route.

## Choose what the Pool will control

1. Open **Tools → Connect to Pool** and paste or scan the single-line invitation
   code. Wayrill shows its folder or URL. Older multiline invitations still work.
   If you received the private key separately, enter it and use **Enter folder
   or URL manually** to supply the source.
2. Under **Local capture**, choose **Proxy** for apps you point at a local
   listener, **TUN** for whole-computer capture, or **Both**. If you already have custom inbounds,
   **Keep existing inbounds** preserves them. Choose **Review configuration**.
3. Check the graph and where each local input goes. When several graphs are
   available, choose one for this computer. Use **More options** to change
   capture, layers, outbounds, or the update interval. If a local inbound
   needs a route, **Inbound assignments** opens automatically.
   **Start routing if stopped** controls whether Wayrill starts routing during
   enrollment. Choose **Connect to Pool** to apply the reviewed configuration.
4. If you chose Proxy, use the shown address and port in your apps or open
   Windows capture settings. **Test outbounds** checks the configured server
   paths. The canvas opens the applied graph automatically.
   Use **Edit configuration choices** to change layers, outbounds or local
   capture later.

For a first check, open a new connection from an app you expect to be captured. Inspect the matching filter’s **Traffic log**. A successful outbound test alone cannot confirm that your app entered the graph. If the invitation offers Loopback exemptions or app protection, review the listed apps and decide separately whether to accept each layer.

After enrollment, refreshes keep the existing inbounds and their settings.
To change them, choose **Edit configuration choices → More options → Local capture**.
Wayrill saves assignments by node ID. Renaming or moving a placeholder
preserves its assignments. A new placeholder stays unused until assigned.
If a publisher recreates a capture placeholder, Wayrill can reconnect it when
exactly one compatible entry leads every local output to the same destination.
If the intended path is unclear, the current routing stays in place.

## Make this computer your own

| What you want to change | Where to change it | What the next delivery does |
| --- | --- | --- |
| Use the administrator’s current default graph, even if it changes | Under **Graph for this computer**, choose **Follow Pool default**. With a single graph, this control is under **More options**. | Follows the published default. Select a named graph to keep using that template. |
| Include or exclude an optional Stash | **More options → Stashes, filters, and outbounds → Stash layers** | Keeps that preference on this computer, even when you follow the Pool’s changing default graph. Other Stashes continue to follow their published defaults. |
| Choose a different traffic filter, DNS filter or outbound | **More options → Stashes, filters, and outbounds** | Pins this graph so the chosen filter or outbound stays attached to the intended node. Other filters can still follow their published defaults. Selecting **Follow Pool default** again clears graph-specific selections and keeps your Stash preferences. |
| Add a domain, IP or application exception | Open the traffic filter and add a personal **Before** or **After** rule | Carries your rules into the updated filter. |
| Add a static DNS record, tune DNS caching or probing, or change an independent outbound’s socket and transport defaults | Edit the node and **Apply** | Keeps your changed fields on that node. Static DNS records merge by host, so a local printer entry and the Pool’s updated bootstrap addresses can coexist. Under **More options → Personal node settings**, clear individual preferences to resume following the Pool. |
| Use a different log level, domain strategy, UDP buffer size or primary geofile | Change the value or primary file in **General settings**, then save and apply | Editing selects **Use my … on this computer** for that setting. You can also check it to keep the current value. Clear it to follow the Pool again. |

Personal node settings belong to a particular graph and node. A newly selected
template uses its own settings. To change a Stash-linked connection, select a
published alternative in **Edit configuration choices**. Rewiring the graph or
editing the publisher’s connection credentials directly requires taking control
of the routes and pauses automatic routing updates.

## When a delivery cannot be used

| What happened | How routing and recovery work |
| --- | --- |
| The source is offline, access was withdrawn, or the file is incomplete | The service keeps the applied configuration. It checks again on the configured timer, even with the desktop closed. |
| A selected optional Stash was withdrawn | A subscriber using individual Stash preferences receives the remaining Stashes. If a chosen outbound needs the withdrawn entry, the service retains the last working delivery. |
| A graph, selected outbound, filter output or capture path is missing or ambiguous | Open **Edit configuration choices**. Review the named conflict, select a replacement, or review the remaining available choices before applying. |
| The publication or local routing changed during setup | Choose **Review latest delivery**. Check the refreshed assignments before applying. |
| Existing local inbounds cannot be reused | Review with **Proxy** or **TUN** to see a fresh capture setup before applying it. |
| Resources, validation or activation fail | The service checks the candidate and required geofiles before switching. If activation has already begun, its recovery checkpoint protects the previous configuration. Check the reported cause, such as a missing custom DAT. A later corrected delivery can apply unattended. |

## Follow updates and recover a draft

The main graph header shows the connected Pool. Click its indicator to see the
last check, change the update interval or resolve a paused or failed update.
The networking service checks for updates while Wayrill is closed. The default
interval is five minutes and can be set from 1 to 1,440 minutes under
**Connection settings**. **Check for updates**
runs an immediate check and reports whether a delivery was applied. The connection
window shows the last check since service startup and when the Pool configuration
was last applied. A failed update keeps the last working configuration.
The canvas follows the applied graph, including its traffic and DNS filters.
**Pool graph up to date** means you are looking at the service’s applied source.
Moving a node or panning the canvas keeps that status. **Unapplied local edits**
means the editor also contains changes you have made. Compatible edits carry
forward when a new delivery arrives. If the same setting changed on both sides,
the canvas shows the working delivery. Under **Connection settings → Export
previous local graph**, you can save the most recently displaced draft, including
its local settings and rules. **Show applied Pool graph** also takes you back
from a separately opened graph. Opening a graph in the editor does not start routing.

On each timer tick Wayrill checks the publication. HTTPS servers with a strong
ETag can answer that the saved publication is current without resending it.
An unchanged delivery leaves the running revision and its connections in place.
If you explicitly stop routing, later updates keep routing stopped.

Regular Stash subscriptions refresh independently. Received entries have a
**Pool ·** prefix. Disconnect to end Pool updates, and choose whether to keep
the entries delivered by that invitation in the Stash. The applied graph can
still use its saved server settings. Pool updates carry forward device capture
settings and independent Stash entries. Applying a different local graph or
changing the published rules directly pauses automatic updates so your applied
changes stay in effect. Use **Edit configuration choices → Apply choices** to
resume and activate the Pool's routing again. An existing enrollment may ask you to
review and apply your choices once when the first new delivery arrives after
upgrading Wayrill.

## Personal traffic rules

Open a Pool routing filter and choose **Add Before rule** or **Add After rule**.
Save the rule, then **Apply** the graph. Before rules can override a published
match, including a Block rule. After rules only match traffic that the published
rules leave unmatched, before the filter's **Unmatched traffic** output. Rules
run in order within each group, and the first enabled match wins.

Wayrill keeps applied personal rules on this computer as the Pool updates the
same filter. Choose existing outputs. If a delivery removes the filter or one of
those outputs, the service keeps the last working configuration and identifies
the conflict. Edit or remove the affected personal rule in the applied graph,
apply that change, then check for updates again.

For example, if the publisher sends all sites through a group, add a **Before** rule for an internal domain that must go to an existing Direct output. To send only otherwise-unmatched sites to your own choice, use **After**. Verify the actual match with a new connection. Contact the publisher if the output you need is missing.
