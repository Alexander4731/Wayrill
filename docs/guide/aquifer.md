# Manage an Xray server with Aquifer

Use **Tools → Wayrill Aquifer** to work on a Linux server. Aquifer has its own window and saved server list. Opening a remote graph leaves this PC’s applied graph alone. **Apply** in Aquifer changes the selected server, so confirm its name and configuration path every time.

## Add a server

Aquifer uses a separately installed WinSCP for SSH and SFTP. For a portable installation, keep `WinSCP.exe` and `WinSCP.com` together and open **Settings → WinSCP setup** to locate it or select an INI file.

1. Test the SSH account and verify the server’s host key in WinSCP. It needs access to the Xray configuration. Administrative operations require root or appropriate noninteractive sudo permissions.
2. On **Servers**, click **Import servers**. Choose **WinSCP** or **PuTTY**, search for the saved profile and select it. PuTTY imports use the current Windows user’s SSH sessions. Set the auto-login username and configure a private key or Pageant. For a custom SSH proxy or interactive setup, try a working WinSCP site instead.
3. Reorder cards with the grip or order buttons. Aquifer remembers the order and preferred configuration path. It reads the linked profile on connection. If the original is renamed, moved or points to a different host, choose **Relink profile** and confirm the new endpoint. Removing the card leaves the source profile and server intact.

## Read status before changing a server

**Refresh all** checks the server cards. The update counts come from the existing APT package lists. A zero count on old indexes can be misleading. Open **Server status → Refresh package lists** for current package information. Packages marked **kept back** are separate from those ready to install.

A server reboot, an Xray restart and an nginx restart have different effects. Check which service needs attention. The nginx row appears when Aquifer detects it. A restart can interrupt active users. Closing Aquifer does not cancel an administrative job that the server has already accepted.

## Follow the public endpoint to a local inbound

1. Click **Open graph**. Check the remote file path. Use **Refresh from server** to read the open file again after an external change. Preserve any unsaved edits first.
2. Select **Nginx** if present. Compare the public name, listener, transport and path with the backend. For example, a public HTTPS location may forward to a loopback-only XHTTP inbound. A client needs that public endpoint. The backend loopback address would connect it to itself.
3. The Nginx node is movable and read-only. Reading uses `nginx -T` under the SSH account. It shows recognizable on-disk routes. It cannot prove nginx loaded those files or that a firewall permits the connection.
4. Follow the inbound’s Users connection to its User set. Check each exported client connection against the public listener. Verify any dynamic or missing route manually.

## Deploy one change

Edit the graph and run **Check**. Review the generated change and the server-side validation result. Confirm **Apply** only for the intended server. Aquifer preserves graph metadata in a companion file beside the Xray configuration and checks it against the server configuration when reading it back.

After deployment, check **Server status** and make a fresh connection from a client. If SSH drops during Apply, reconnect and inspect the job result and files before retrying. A lost desktop response does not establish whether the server committed or restored the change.

For managed client configurations, [Pool can use the observed User sets](pool.md#use-accounts-observed-by-aquifer). For a relay between PCs, see [Private forwarding](private-forwarding.md). The [Aquifer deployment reference](https://github.com/eliotcougar/Wayrill/blob/main/aquifer/docs/CONFIG-DEPLOYMENT.md) covers validation, backups and recovery.
