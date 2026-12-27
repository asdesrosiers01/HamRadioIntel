import { useState } from 'react';
import { send, useApi } from '../../store.ts';

const GUIDE = 'https://github.com/asdesrosiers01/HamRadioIntel/blob/main/docs/tailscale.md';

export function AccessPanel() {
  const { data, error } = useApi<{ required: boolean; loggedIn: boolean }>('access');
  const [failed, setFailed] = useState('');
  // Loading the page again also removes what it holds in memory.
  const leave = (path: string) => () => { setFailed(''); send(path, 'POST', {}).then(() => location.reload(), (e) => setFailed(e.message)); };
  return <section>
    <h2>Password login</h2>
    {data ? <p>{data.required ? 'A password is set. Everyone must log in, also on this computer.' : 'No password is set. The map answers only to this computer.'}</p> : <p className="dim">{error ?? 'Loading'}</p>}
    {data?.required ? <div className="buttons"><button onClick={leave('logout')}>Log out</button><button onClick={leave('access/logout-all')}>Log out everywhere</button></div> : null}
    {failed ? <p className="err" role="alert">{failed}</p> : null}
    <p className="dim">To {data?.required ? 'change' : 'set'} it, run <code>npm run set-password</code> in the program folder on the server.{data?.required ? <> To remove it, run <code>npm run set-password -- --remove</code>.</> : null}</p>
    <details><summary>Open the map on your phone or another computer</summary>
      <ol className="access-steps">
        <li>Set a password.</li>
        <li>Turn on HTTPS certificates in Tailscale.</li>
        <li>Start the program with <code>HRI_ALLOWED_HOSTS</code> set to the full Tailscale name of this computer.</li>
        <li>Run <code>tailscale serve --bg 7373</code>. Never use <code>tailscale funnel</code>.</li>
      </ol>
      <p><a href={GUIDE} target="_blank" rel="noreferrer">Read the full guide first</a></p>
    </details>
  </section>;
}
