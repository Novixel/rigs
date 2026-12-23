// Sends one email-backup email for real, through Resend, to check it arrives and looks right.
//   RESEND_API_KEY=re_… node scripts/send-test-restore-email.mjs you@example.ca
// Optional: MAIL_FROM (a domain verified in Resend; default GoToRig <backup@gotorig.ca>) and
// RESTORE_ORIGIN (where the link points; default https://gotorig.ca). The code in it is made up and
// isn't stored anywhere, so the link only shows the app; it can't link a phone.
import { randomInt } from 'node:crypto';
import { sendMail, mailReady } from '../server/mail.mjs';
import { restoreEmail } from '../server/restore.mjs';
import { cleanEmail } from '../public/restore.js';

const to = cleanEmail(process.argv[2]);
if (!to) { console.error('Usage: node scripts/send-test-restore-email.mjs you@example.ca'); process.exit(2); }
if (!mailReady()) { console.error('RESEND_API_KEY is not set (or doesn’t look like re_…).'); process.exit(2); }
const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
const m = restoreEmail(code, `${process.env.RESTORE_ORIGIN || 'https://gotorig.ca'}/#restore=TEST-${'x'.repeat(32)}`);
try {
  const id = await sendMail({ to, subject: `[Test] ${m.subject}`, text: m.text, html: m.html });
  console.log(`Sent to ${to} (Resend id ${id}).`);
} catch (e) { console.error(`Not sent: ${e.message}`); process.exit(1); }
