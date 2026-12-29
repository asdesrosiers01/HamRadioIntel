# Access

An optional password for the map. To open the map on another device, set one first, then read [Tailscale](tailscale.md).

## Without a password

The map answers only to a browser on the same computer, at `localhost`, `127.0.0.1` or `[::1]`. Every other request is refused, also when `HRI_HOST` and `HRI_ALLOWED_HOSTS` allow it. In earlier versions those two settings were enough.

Some proxies do not say that they pass a request on. The program cannot tell those from your own browser, so set a password before you put any proxy in front of it.

## Set, change or remove it

Run these in the program folder on the server:

| Command | Does |
|---|---|
| `npm run set-password` | Sets a new password |
| `npm run set-password -- --remove` | Turns the login off, after you type `yes` |

- Use 15 to 256 characters. Several unrelated words are fine. Very common phrases are refused.
- A running server uses the change at once, and everyone is logged out.
- If the server uses `HRI_DATA_DIR`, set the same value for this command.
- **Forgot it?** Set a new one. The old one cannot be read back: only a hash is kept, in `data/access.json`.
- **"The password file is damaged"** means that nobody gets in until you set a new one.

## What the login protects

- All data and settings, the live updates, and tuning. The empty page itself can be loaded by anyone who can reach the server.
- Everyone must log in, also on the server computer.
- It does not protect against someone who can use your account on the server computer. Programs there can read the data folder, and other local web servers can receive the login cookie if you open them in the same browser.

## Logging in

- A login lasts 30 days, or 7 days without use. Change this under **Setup**, **Login time limits**.
- **A restart of the server logs everyone out.** At most 50 browsers can be logged in; the oldest is logged out first.
- After a wrong password you wait 1 second, then 2, 4 and so on, up to 15 minutes. The wait is the same for everyone, because there is one password.
- After 100 wrong passwords in a row, login is locked until you run `npm run set-password`. Browsers already logged in keep working.
- From another device, login works only over HTTPS: through [Tailscale](tailscale.md), or from the server itself with `HRI_TLS_CERT` and `HRI_TLS_KEY`, as in a [container](docker.md).
- After a logout, live updates in another tab can go on for up to 25 seconds.

## Limits

One shared password suits a home, not a public service. Get a separate security review before you use it more widely. Never open the program to the Internet.
