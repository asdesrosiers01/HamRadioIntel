# Open the map on another device with Tailscale

[Tailscale](https://tailscale.com) links your own devices in a private network. **These steps have not been tested with this program.** You do them yourself; the program never changes Tailscale.

1. **Set a password.** Run `npm run set-password` in the program folder. See [Access](access.md).
2. **Turn on HTTPS certificates** in Tailscale: [guide](https://tailscale.com/docs/how-to/set-up-https-certificates). This publishes the name of the computer and of your tailnet in a public log. Rename the computer first if its name is private.
3. **Start the program with the full name of the computer**, ending in `ts.net`. Replace `device.tailnet.ts.net` with yours.

   Windows PowerShell:
   ```
   $env:HRI_ALLOWED_HOSTS = 'device.tailnet.ts.net'
   npm start
   ```
   macOS or Linux:
   ```
   HRI_ALLOWED_HOSTS=device.tailnet.ts.net npm start
   ```
4. **Run `tailscale serve --bg 7373`** ([guide](https://tailscale.com/docs/features/tailscale-serve)). It stays on after a restart of the computer.
5. **Open `https://device.tailnet.ts.net`** on the other device and log in.

| To | Run |
|---|---|
| Check | `tailscale serve status` |
| Stop | `tailscale serve reset` (clears all Serve settings on that computer) |

- Never use `tailscale funnel`. It opens the program to the whole Internet. The program refuses requests that Tailscale marks as coming through Funnel.
- Keep `HRI_HOST` at `127.0.0.1`, its default.
- The servers that send map images and fonts to your browser see the address of the page, so they learn the name of the computer and of your tailnet. OpenStreetMap requires this.
- Alerts pop up only in browsers where you turned them on.

| Message | Do this |
|---|---|
| Host not allowed | Check the name in step 3, then start the program again |
| Set a password on the server first | Step 1 |
| Use HTTPS | Open the address that begins with `https://` |
