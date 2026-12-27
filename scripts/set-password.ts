// Sets or removes the login password. It is asked for here or read from a pipe, never taken from the command line.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PASSWORD_FILE, passwordFault, readPassword, removePassword, savePassword } from '../server/features/access/password.ts';

type Input = NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?(on: boolean): unknown };
type Output = { write(s: string): unknown };

/** Reads one line from the keyboard. What is typed is shown only if show is true. Null after Ctrl+C. */
function ask(input: Input, out: Output, question: string, show = false): Promise<string | null> {
  return new Promise((done) => {
    let text = '';
    const end = (v: string | null) => {
      input.off('data', key);
      input.setRawMode?.(false);
      input.pause();
      out.write('\n');
      done(v);
    };
    const key = (d: string | Buffer) => {
      // Arrow keys and the like send escape codes, which are not part of a password.
      for (const c of String(d).replace(/\x1b(\[[0-9;?]*[ -\/]*[@-~]|O.|.)?/g, '')) {
        if (c === '\r' || c === '\n') return end(text);
        if (c === '\x03' || c === '\x04') return end(null);
        if (c === '\b' || c === '\x7f') { if (text) { text = [...text].slice(0, -1).join(''); if (show) out.write('\b \b'); } }
        else if (c >= ' ') { text += c; if (show) out.write(c); }
      }
    };
    out.write(question);
    input.setRawMode?.(true);
    input.setEncoding('utf8');
    input.on('data', key);
    input.resume();
  });
}
/** The first line that comes through a pipe. */
async function firstLine(input: Input): Promise<string> {
  let text = '';
  input.setEncoding('utf8');
  for await (const d of input) { text += d; if (text.includes('\n') || text.length > 10000) break; }
  return text.replace(/^\u{feff}/u, '').split(/\r?\n/)[0];
}

/** Resolves the exit code. */
export async function run(args: string[], input: Input, out: Output): Promise<number> {
  const say = (s: string, code = 1) => { out.write(s + '\n'); return code; };
  const remove = args.length === 1 && args[0] === '--remove';
  if (args.length && !remove) return say('Do not put the password on the command line: it stays in the history of the terminal. Nothing was changed. Run npm run set-password and type it when asked.');
  if (remove) {
    if (readPassword().kind === 'none') return say('No password is set.', 0);
    const question = 'Without a password, the map answers only to this computer. Type yes to remove the password: ';
    const answer = input.isTTY ? await ask(input, out, question, true) : await firstLine(input);
    if (answer?.trim().toLowerCase() !== 'yes') return say('Nothing was changed.');
    await removePassword();
    return say('The password is removed.', 0);
  }
  let password: string | null;
  if (input.isTTY) {
    out.write('Choose a password of at least 15 characters. It is not shown while you type.\n');
    password = await ask(input, out, 'New password: ');
    if (password === null) return say('Nothing was changed.');
    const fault = passwordFault(password);
    if (fault) return say(fault + ' Nothing was changed.');
    const again = await ask(input, out, 'Same password again: ');
    if (again === null) return say('Nothing was changed.');
    if (again.normalize('NFC') !== password.normalize('NFC')) return say('The two passwords are not the same. Nothing was changed.');
  } else {
    password = await firstLine(input);
    const fault = passwordFault(password);
    if (fault) return say(fault + ' Nothing was changed.');
  }
  await savePassword(password);
  return say('The password is set. Everyone must log in, also on this computer. A running server uses it at once.\nSaved, as a hash, in ' + PASSWORD_FILE, 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Only this user may read the new file, on systems that support it.
  process.umask(0o077);
  try { process.exitCode = await run(process.argv.slice(2), process.stdin, process.stdout); } catch (e: any) {
    console.error('The password could not be saved: ' + (e?.code ?? e?.message));
    process.exitCode = 1;
  }
  process.stdin.destroy();
}
