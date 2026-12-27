# Logging programs

Adds the contacts you log in other programs to your log here, as you log them. It only listens: it never keys a radio and never changes the other program's log.

**Tested only against simulated programs. Reports from real use are welcome.**

## WSJT-X and JTDX

1. Here: **Setup**, **Station**, turn on **WSJT-X decodes**.
2. WSJT-X: Settings, Reporting, UDP Server `127.0.0.1`, port `2237`.
3. JTDX: Settings, Reporting, Primary UDP Server `127.0.0.1`, port `2237`. Leave **Accept UDP requests** off.

If N1MM or another program also uses port 2237, set the same multicast group, such as `239.0.0.1`, in every program.

Read: decodes, frequency and mode, and logged contacts.

## N1MM Logger+

1. N1MM: Config, Configure Ports, Broadcast Data. Tick **Contacts** and enter `127.0.0.1:12060`.
2. Here: **Setup**, **Logging programs**, turn on **N1MM Logger+**.

Read: new, edited and deleted contacts. A deleted contact goes after 5 seconds. It stays if another program or an import also has it, or if it is confirmed. Port 13064 is refused, because N1MM takes radio commands there.

## N3FJP

1. N3FJP: Settings, Application Program Interface, tick **TCP API Enabled**. Port `1100`.
2. Here: **Setup**, **Logging programs**, turn on **N3FJP**.

Read: each contact you enter, and its grid, state and frequency if N3FJP gives them. Only two requests are ever sent: the name of the program, and the last contact.

N3FJP does not say which contact was edited or deleted. After a change, import your log again. An import does not take away a deleted contact.

## Good to know

- Times from N1MM and N3FJP are taken as UTC. This is unconfirmed; check your first contact.
- The same contact from two programs becomes one record.
- A contact without a grid is saved without a position, so it is not on the map.
- Callsigns longer than 15 characters, or with characters other than letters, digits and `/`, are refused.
- Contacts logged while this program is not running are missed. Import an ADIF file to add them.
- If a contact cannot be saved, the link under **Radios** says so.
