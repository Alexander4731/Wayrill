# Set the timezone for one application

Open **Tools → Timezone spoofing**. Choose a detected browser or add a running program, executable or installed package. Browsers can be configured here without installing Companion. This setting changes the local time that a supported app sees. Windows keeps its timezone and clock.

## Pick a source

| Choice | When to use it |
| --- | --- |
| **Off** | Return to the Windows timezone. |
| **Manual** | Select a timezone from the list. Use this for a stable choice independent of the exit address. |
| **Main outbound** | Look up the exit of the applied graph’s Main route. Mark an outbound as Main first. |
| **Custom outbound** | Select a server, group or chain in Stash. You can do this even if no graph is applied. |

The two outbound choices ask `ipwho.is` for the zone associated with the observed exit IP. The location is an estimate. A failed lookup leaves the previous override in place. With no applied graph, DNS can depend on the Windows resolver.

Wayrill saves the resolved zone separately from routing. Restarting the service or routing does not choose a new zone. Apply again after switching to a different exit. A group can change members, and different sites can take different routes. There is one timezone per configured browser, shared across tabs, frames and workers.

## Make the change take effect

1. Leave **Initialization** on **Automatic** for a first attempt. Save the change.
2. For Chromium browsers, reload the relevant pages. In [Companion](browser-companion.md), **Time Zone → Apply and reload web tabs** does that for you. Save unfinished form data first.
3. Firefox and applications that read their zone at startup need a full exit and restart. Wait for **startup timezone prepared** where shown. Close background and tray copies too. Repeat after changing the setting or turning it off.
4. If the app retains its Windows zone, try **Before the app starts** and restart it. For a packaged app, launch it once to discover the executable, wait for preparation and then restart. An app upgrade that changes its path can require another discovery.

In a browser, compare the result of `Intl.DateTimeFormat().resolvedOptions().timeZone` on a fresh page with your selection. Windows can map several IANA names to the same native timezone. An old page may still hold a date formatter created before the change.

## Limits

Recognized Electron, Node.js, .NET, Go, Python, JVM and Qt applications can require startup initialization. A rule for a shared runtime such as `java.exe` applies to programs using that executable. A protected process, a WebView with its own settings, or an app that reads a fixed account timezone may ignore the override.

Wayrill supports x86 and x64 applications on x64 Windows. The setting has no effect on a remote account, a virtual machine, WSL, a container, the IP address, or the route. [How the service applies a preference](../development/companion-timezone-prototype.md).
