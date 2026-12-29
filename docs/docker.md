# Run the map in a container

For a home server or NAS that is always on. Other devices at home then open the map over HTTPS, after a login. It uses the standard Node.js image, so there is no image to build.

**Never forward the port on your router.** The login has had no independent security review.

## Set it up

1. **Build the program** on any computer with Node.js 22.18 or newer: `npm ci`, then `npm run build`.
2. **Make three folders on the server:** `app`, `data` and `config`.
3. **Copy into `app`:** `config/station.example.json` (in its `config` folder), `dist`, `node_modules`, `reference`, `scripts`, `server`, `shared` and `package.json`.
4. **To keep your station,** copy `config/station.local.json` into `config`, and your `data` folder into `data`. Otherwise enter it under **Setup** later.
5. **Edit [docker-compose.yml](../docker-compose.yml):** the three folders, the time zone, and `HRI_ALLOWED_HOSTS`, the address of the server.
6. **Start it** with `docker compose up -d`, or paste the file into a new stack in Portainer.
7. **Set the password.** Open a console in the container and run `node scripts/set-password.ts`. Until then the map answers no other device.
8. **Open `https://` and the address, with `:7373`.**

**"All predefined address pools have been fully subnetted"** means that Docker has no room for another network. Add `network_mode: bridge` to the service, so that it uses the network that is already there.

## The browser warning

The server makes its own certificate on the first start, so the browser warns that it does not know who issued it. The connection is encrypted, but the browser cannot confirm that it reached your server. To remove the warning, install `data/tls/cert.pem` as trusted on your device, or use [Tailscale](tailscale.md).

The certificate is valid for 825 days and only for the addresses in `HRI_ALLOWED_HOSTS`. After a change of address, or to renew it, run `node scripts/make-cert.ts --new` in the container and restart it.

`key.pem` in the same folder is private. Keep the `data` folder out of shares that others can read.

## What is different in a container

| Part | In a container |
|---|---|
| Radio or MeshCore on USB | Not reachable, unless you plug it into the server and pass the device to the container |
| Tuning (rigctld), KISS, N3FJP | Enter the address of the computer that runs them, not `127.0.0.1` |
| WSJT-X, N1MM Logger+ | They send UDP. Publish that port too, allow other computers under Setup, and send to the address of the server |

None of these links has been tried from a container.

## Update it

Replace the contents of `app` with the new version and restart the container. `data` and `config` stay as they are.
