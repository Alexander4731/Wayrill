# Your first connection

A new graph contains **Local proxy → Direct**. A program that connects to that proxy will use the PC’s normal internet connection. Other programs will keep doing what they did before. This makes it possible to test Wayrill on one app before changing Windows networking.

| What you have | Where to begin |
| --- | --- |
| A Wayrill Pool invitation | [Join the Pool](join-pool.md). The invitation supplies a graph and the server choices. |
| A subscription URL, server link or configuration file | Follow the walkthrough below. |
| An existing Wayrill backup | [Restore the backup](backups.md), then check the selected network interfaces. |
| No server yet | Try the local proxy with Direct. Wayrill supplies the routing software. You supply any remote servers. |

## Install Wayrill

Download the Windows x64 setup executable from [GitHub Releases](https://github.com/eliotcougar/Wayrill/releases) for Windows 10 or 11. Approve the installer so it can register the networking service. The editor runs under your normal account. Windows may warn that the installer is unsigned.

Keep **Original (XTLS)** for a first run. It is bundled. Choose additional regional lists if your rules need them and you are online. You can change these under [General settings](resources-defaults.md) later. Already have Wayrill? Read [Upgrading](upgrades.md) first.

## Try one app

1. Open the graph and check the listener address. The default **Mixed** proxy accepts HTTP and SOCKS on `127.0.0.1:10808`. If the port is occupied, choose an unused port and use that same port in the client.
2. Click **Check**, review the messages, then **Validate** to have the core check the generated configuration. Close the results and click **Start**.
3. In an app with its own proxy settings, select HTTP or SOCKS5, enter `127.0.0.1` as the host and `10808` as the port. For SOCKS, let the proxy resolve names if the app offers that option.
4. Open a new connection. In **View → Traffic statistics**, check that data passes through Local proxy. Seeing your usual public IP is expected with Direct.

If you prefer to test with a browser that follows Windows settings, use **Settings → System traffic capture → Windows proxy**. Choose the graph’s local listener and the scope you intend to change. This can affect other programs too. [Compare capture options](capture.md) before enabling system-wide settings.

## Switch to your server

1. Open **Stash → Import / add subscription**. For a subscription, choose **Subscription URL**, enter the group and URL, then **Add & download**. For a link, choose **Paste configurations → Import into stash**. Use **Import file** for a saved file.
2. Check the download path. A subscription fetched through Wayrill needs an already working route. Review **Refresh automatically** and **Remove unreachable servers** before the first download, especially on an unreliable network.
3. In **Outbounds**, test the server. A successful delay measurement tells you the test destination responded through that profile.
4. Close Stash. Right-click **Direct** on the canvas, choose **Replace → Select from Stash…**, select the profile and click **Replace**. If the graph is running, this switches the route immediately. If stopped, check the graph and click **Start**.
5. Make a fresh request in the same app. Compare the exit IP with the result for your server. An existing browser connection may keep its previous route.

## Capture programs that ignore the proxy

Back up the working graph first. Open **File → Load Example → TUN → Direct**. The example includes a DNS path. Select a working uplink, inspect the DNS settings and replace Direct on the traffic path with your server. Keep a working path to the DNS resolver and to the server itself.

Check and validate the graph. Choose **Apply** if already running or **Start** otherwise. Remove the test proxy from the app and open a new connection. You do not need to turn on Windows proxy for TUN. Read [Windows capture](capture.md) and [Internet sharing](sharing.md) before combining multiple capture methods.

## Add routing rules and verify them

Once the basic connection works, add a **Routing filter** from **Rules & filters**
between the source's Data output and your outbounds. For example, send private
network addresses to Direct and use the proxy for Unmatched traffic. The
[traffic-rules guide](traffic-rules.md) walks through the editor.

Open the filter's **Traffic log** to see the destination, matched rule and chosen
output. Search for a site you just opened. The Direct starters do not contain a
filter, so they do not have a filter traffic log until you add one.

For ready-made demonstrations, see the [examples guide](examples.md). Examples
with remote servers use fictional profiles that you must replace.

## Understand Apply, Stop and Close

| Action | Result |
| --- | --- |
| Edit a node or open a graph | Change the draft. |
| Check, then Validate | Review the draft and generated configuration. |
| Start | Activate the draft while routing is stopped. |
| Apply | Activate changes to the running graph. |
| Restart | Restart the current configuration when the draft already matches. |
| Replace an outbound while routing runs | Switch that active route immediately, leaving unrelated draft edits unapplied. |
| Stop | End routing and restore Windows settings still owned by Wayrill. |
| Close the window | Hide the editor in the tray. Routing continues. |
| File → Close Wayrill | Exit the editor. Service-owned routing can continue. |

If you manually entered a proxy in another app, remove it there after stopping
Wayrill. An app cannot connect to a local proxy that is no longer listening.

The Windows controller service remains available while routing is stopped.
Windows Services showing it as Running does not mean that your graph is active.
Use Wayrill's routing status to check that.

In **Settings → Startup…**, choose when routing and the editor start independently.

- **Start routing at boot before sign-in** runs the applied configuration when
  Windows boots. If you stop routing, the next boot starts a new run.
- **Start Wayrill when I sign in** opens the editor for your Windows account.
  Select **Start minimized to the system tray** to keep the window hidden until
  you open it from the tray or Start menu.

Choose **Apply** to save. [Back up](backups.md) the setup before making larger changes.

If something fails, use [Troubleshooting](troubleshooting.md) to distinguish a
server problem from capture, DNS or rule selection.
