// Hull Punch admin CLI — CD keys + account management.
// Uses the same DATA_DIR / DB_PATH environment as the server.
//
//   node server/cli.js generate [count] [label]
//   node server/cli.js list
//   node server/cli.js revoke <cd-key>
//   node server/cli.js users
//   node server/cli.js reset-password <handle> [new-passphrase]
//   node server/cli.js delete-user <handle> [--force]
//
// In Docker: docker compose exec hullpunch node --disable-warning=ExperimentalWarning server/cli.js generate 5
import crypto from 'node:crypto';
import * as db from './db.js';

function usage() {
  console.log(`HULL PUNCH — ADMIN CLI

CD KEYS (invite codes)
  generate [count] [label]       Generate N new CD keys (1-500, default 1)
  list                           List keys (hint, label, used status)
  revoke <cd-key>                Revoke an unused CD key

ACCOUNTS
  users                          List registered marines and lock status
  reset-password <handle> [new-passphrase]
                                 Set a new passphrase and revoke all active sessions.
                                 If no passphrase is given, a temporary one is generated and printed once.
  delete-user <handle> [--force] Delete an account, its sessions and all inventory items.
                                 Refuses if the account is locked in an active raid unless --force is given.

  help                           Show this help

Aliases: gen/new (generate), passwd (reset-password), deluser/delete-account (delete-user),
         ls/list-users (users).

Environment: DATA_DIR (default ./data) or DB_PATH point at the server's database.
CD keys are stored hashed; the plaintext is shown only once at generation time.`);
}

function ts(unixMs) {
  if (!unixMs) return '-';
  return new Date(unixMs).toISOString().replace('T', ' ').slice(0, 19);
}

function randomPassphrase() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(16);
  let out = '';
  for (let i = 0; i < 16; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

const [cmd = 'help', ...args] = process.argv.slice(2);

try {
  if (cmd === 'generate' || cmd === 'gen' || cmd === 'new') {
    const count = Math.max(1, Math.min(500, parseInt(args[0] || '1', 10) || 1));
    const label = args.slice(1).join(' ').slice(0, 48);
    const keys = db.generateCdKeys(count, label);
    if (process.stdout.isTTY) {
      console.log(`\nHULL PUNCH — ${keys.length} CD KEY(S) GENERATED (store them now; plaintext cannot be recovered)\n`);
    }
    for (const k of keys) console.log(k);
    if (process.stdout.isTTY) console.log('');
  } else if (cmd === 'list' || cmd === 'ls') {
    const keys = db.listCdKeys();
    if (!keys.length) {
      console.log('No CD keys. Generate some with: node server/cli.js generate <count>');
    } else {
      console.log('STATUS   HINT  LABEL                 CREATED (UTC)        USED (UTC)');
      for (const k of keys) {
        const status = k.usedAt ? 'USED  ' : 'UNUSED';
        const lbl = (k.label || '-').padEnd(20).slice(0, 20);
        console.log(`${status}   …${k.hint}  ${lbl}  ${ts(k.createdAt).padEnd(19)}  ${ts(k.usedAt)}`);
      }
      const unused = keys.filter((k) => !k.usedAt).length;
      console.log(`\n${keys.length} key(s): ${unused} unused, ${keys.length - unused} used.`);
    }
  } else if (cmd === 'revoke' || cmd === 'delete' || cmd === 'rm') {
    if (!args[0]) { console.error('Missing key. Usage: node server/cli.js revoke <cd-key>'); process.exit(1); }
    db.revokeCdKey(args[0]);
    console.log('Revoked unused CD key.');
  } else if (cmd === 'users' || cmd === 'list-users' || cmd === 'accounts' ||
             (cmd === 'user' && (args[0] === 'list' || args[0] === 'ls' || !args[0]))) {
    const users = db.listUsers();
    if (!users.length) {
      console.log('No registered users.');
    } else {
      console.log('HANDLE            STATUS    CREDITS  EXTRACT  KIA  KILLS  LOCKER  LAST SEEN (UTC)      PLAYER ID');
      for (const u of users) {
        const handle = u.handle.padEnd(16).slice(0, 16);
        const status = (u.inRaid ? 'IN RAID' : 'IDLE   ');
        console.log(`${handle}  ${status}  ${String(u.credits).padStart(7)}  ${String(u.extractions).padStart(7)}  ${String(u.deaths).padStart(3)}  ${String(u.kills).padStart(5)}  ${String(u.lockerSlotsMax).padStart(6)}  ${ts(u.lastSeen).padEnd(19)}  ${u.playerId}`);
      }
      console.log(`\n${users.length} user(s).`);
    }
  } else if (cmd === 'reset-password' || cmd === 'resetpass' || cmd === 'passwd') {
    const handle = args[0];
    if (!handle) {
      console.error('Missing handle. Usage: node server/cli.js reset-password <handle> [new-passphrase]');
      process.exit(1);
    }
    let pass = args[1];
    let generated = false;
    if (!pass) {
      pass = randomPassphrase();
      generated = true;
    }
    const res = db.resetPassphrase(handle, pass);
    console.log(`Password reset for ${res.handle} (${res.playerId}). Active sessions revoked: ${res.sessionsRevoked}.`);
    if (generated) console.log(`NEW TEMPORARY PASSPHRASE (shown once): ${pass}`);
  } else if (cmd === 'delete-user' || cmd === 'deluser' || cmd === 'delete-account' ||
             (cmd === 'user' && (args[0] === 'delete' || args[0] === 'del' || args[0] === 'rm'))) {
    const rest = cmd === 'user' ? args.slice(1) : args;
    const force = rest.includes('--force') || rest.includes('-f');
    const handle = rest.find((a) => !a.startsWith('-'));
    if (!handle) {
      console.error('Missing handle. Usage: node server/cli.js delete-user <handle> [--force]');
      process.exit(1);
    }
    const res = db.deleteUser(handle, { force });
    console.log(`Deleted user ${res.handle} (${res.playerId}). Removed ${res.itemsDeleted} item(s), ${res.sessionsDeleted} session(s)${res.raidsCancelled ? `, cancelled ${res.raidsCancelled} empty raid(s)` : ''}.`);
  } else if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    usage();
  } else {
    console.error(`Unknown command: ${cmd}\n`);
    usage();
    process.exit(1);
  }
} catch (e) {
  const msg = e.message || String(e);
  if (msg === 'KEY_NOT_FOUND') console.error('Error: no CD key matches that code.');
  else if (msg === 'KEY_ALREADY_USED') console.error('Error: that CD key has already been redeemed and cannot be revoked.');
  else if (msg === 'BAD_CDKEY') console.error('Error: malformed CD key.');
  else if (msg === 'USER_NOT_FOUND') console.error('Error: no account matches that callsign.');
  else if (msg === 'USER_IN_RAID') console.error('Error: that account is locked in an active raid. Finish/reconnect the raid or pass --force to delete anyway.');
  else if (msg === 'BAD_PASSPHRASE') console.error('Error: passphrase must be 4-128 characters.');
  else console.error('Error:', msg);
  process.exit(1);
}
