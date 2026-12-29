// Makes a self-signed certificate, so that other devices at home can log in over HTTPS.
// The names come from the command line or from HRI_ALLOWED_HOSTS. An existing certificate is kept unless --new is given.
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DAYS = 825;

// The few parts of DER (X.690) that a certificate (RFC 5280) needs.
const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const n = body.length;
  return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), body]);
};
const hex = (s: string) => Buffer.from(s, 'hex');
const seq = (...p: Buffer[]) => der(0x30, ...p);
const time = (t: Date) => der(0x17, Buffer.from(t.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
const ECDSA_SHA256 = seq(der(6, hex('2a8648ce3d040302')));

/** IPv4 addresses and host names. IPv6 addresses are refused. */
export function makeCertificate(names: string[], now = Date.now()): { cert: string; key: string } {
  if (!names.length) throw new Error('Name the address of this computer, for example: npm run make-cert -- 192.0.2.10');
  const alt = names.map((n) => {
    if (net.isIPv4(n)) return der(0x87, Buffer.from(n.split('.').map(Number)));
    if (!/^[a-z0-9]([a-z0-9.-]{0,250}[a-z0-9])?$/i.test(n)) throw new Error('Not a host name or IPv4 address: ' + n);
    return der(0x82, Buffer.from(n));
  });
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40;
  const who = seq(der(0x31, seq(der(6, hex('550403')), der(0x0c, Buffer.from('HamRadioIntel')))));
  const extensions = der(0xa3, seq(
    seq(der(6, hex('551d13')), der(1, hex('ff')), der(4, seq())), // not an authority
    seq(der(6, hex('551d25')), der(4, seq(der(6, hex('2b06010505070301'))))), // for web servers
    seq(der(6, hex('551d11')), der(4, seq(...alt))),
  ));
  const body = seq(der(0xa0, der(2, hex('02'))), der(2, serial), ECDSA_SHA256, who,
    seq(time(new Date(now - 86400000)), time(new Date(now + DAYS * 86400000))), who, publicKey.export({ type: 'spki', format: 'der' }), extensions);
  const all = seq(body, ECDSA_SHA256, der(3, hex('00'), sign('sha256', body, privateKey)));
  return {
    cert: '-----BEGIN CERTIFICATE-----\n' + all.toString('base64').replace(/.{1,64}/g, '$&\n') + '-----END CERTIFICATE-----\n',
    key: String(privateKey.export({ type: 'pkcs8', format: 'pem' })),
  };
}

function run(args: string[]): string {
  const folder = path.resolve(process.env.HRI_DATA_DIR ?? 'data', 'tls');
  const [certFile, keyFile] = ['cert.pem', 'key.pem'].map((n) => path.join(folder, n));
  if (!args.includes('--new') && existsSync(certFile) && existsSync(keyFile)) return 'The certificate in ' + folder + ' is kept. Add --new to replace it.';
  const given = args.filter((a) => a !== '--new');
  const names = given.length ? given : (process.env.HRI_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  const { cert, key } = makeCertificate(names);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(keyFile, key, { mode: 0o600 });
  chmodSync(keyFile, 0o600);
  writeFileSync(certFile, cert);
  return 'A certificate for ' + names.join(', ') + ' is in ' + folder + '. It is valid for ' + DAYS + ' days.';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(run(process.argv.slice(2))); } catch (e: any) {
    console.error('No certificate was made: ' + e.message);
    process.exitCode = 1;
  }
}
