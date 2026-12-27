// Wraps the whole page and shows the login form in its place when one is needed.
// store.ts raises the window event 'hri-login' when the server answers 401.
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import './style.css';

type View = { is: 'asking' } | { is: 'open' } | { is: 'login' } | { is: 'refused'; why: string };
const duration = (s: number) => (s >= 60 ? Math.floor(s / 60) + ' min ' : '') + (s % 60) + ' s';

export function Gate({ children }: { children: ReactNode }) {
  const [view, setView] = useState<View>({ is: 'asking' });
  const asked = useRef(0);
  const ask = useCallback(async () => {
    const mine = ++asked.current;
    let next: View = { is: 'open' };
    try {
      const r = await fetch('/api/access', { cache: 'no-store' });
      const body = await r.json();
      if (!r.ok && body.error) next = { is: 'refused', why: body.error };
      else if (body.required && !body.loggedIn) next = { is: 'login' };
    } catch { /* The page itself says that the server does not answer. */ }
    if (mine === asked.current) setView((v) => (v.is === next.is && v.is !== 'refused' ? v : next));
  }, []);
  useEffect(() => {
    void ask();
    // The answer can be older than a login made since, so ask instead of believing it.
    addEventListener('hri-login', ask);
    return () => { asked.current++; removeEventListener('hri-login', ask); };
  }, [ask]);
  if (view.is === 'open') return <>{children}</>;
  if (view.is === 'login') return <Login done={ask} />;
  if (view.is === 'refused') return <div className="access-login"><h1>HamRadioIntel</h1><p className="err" role="alert">{view.why}</p><button onClick={ask}>Try again</button></div>;
  return null;
}

function Login({ done }: { done: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(Date.now());
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => { setNow(Date.now()); if (Date.now() >= until) setUntil(0); }, 250);
    return () => clearInterval(t);
  }, [until]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || left || !password) return;
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-HRI': '1' }, body: JSON.stringify({ password: password.normalize('NFC') }) });
      // 409: the password was removed or changed on the server.
      if (r.ok || r.status === 409) { setPassword(''); done(); }
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        const wait = Number(r.headers.get('Retry-After')) || 0;
        setError(body.error ?? 'The server answered with HTTP ' + r.status + '.');
        setNow(Date.now());
        setUntil(wait ? Date.now() + wait * 1000 : 0);
      }
    } catch { setError('The server is not answering.'); }
    setBusy(false);
  };
  return <form className="access-login" onSubmit={submit}>
    <h1>HamRadioIntel</h1>
    <label className="field"><span>Password</span><input type="password" name="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} /></label>
    <button className="primary" disabled={busy || left > 0 || !password}>{busy ? 'Checking' : 'Log in'}</button>
    <p className="err" role="alert">{error}</p>
    {left ? <p className="dim num">Try again in {duration(left)}.</p> : null}
  </form>;
}
