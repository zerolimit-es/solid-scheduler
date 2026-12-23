/**
 * The dashboard's own emails (confirmation, cancellation): user-supplied
 * text must not become HTML, and times are shown in the account's timezone.
 */
import { describe, it, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Organizer emails only go to confirmed addresses, recorded in the database
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solid-scheduler-email-test-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
delete process.env.DB_ENCRYPTION_KEY;

const sent = [];
let email, cloudEmail, config;
// The real factory, kept before it is replaced, to build messages the way nodemailer will
const realCreateTransport = nodemailer.createTransport.bind(nodemailer);

before(async () => {
  // Capture mail instead of sending it
  nodemailer.createTransport = () => ({
    sendMail: async (message) => { sent.push(message); return { messageId: 'test' }; },
    verify: async () => true,
  });
  email = await import('./email.js');
  ({ default: config } = await import('../config/index.js'));
  cloudEmail = await import('../cloud/services/email.js');
  const { getDb } = await import('../cloud/models/database.js');
  getDb().prepare("INSERT INTO email_verifications (tenant_id, verified_email) VALUES ('t-olga', 'olga@example.com')").run();
});

beforeEach(() => { sent.length = 0; });

const booking = (over = {}) => ({
  id: 'booking-1',
  title: 'Meeting with <b>Eve</b>',
  start: new Date('2030-07-15T08:00:00Z'), // 10:00 in Paris
  end: new Date('2030-07-15T08:30:00Z'),
  location: 'Room "A" & <i>B</i>',
  notes: '<img src=x onerror=alert(1)> see https://evil.example',
  organizer: { name: 'Olga <SCRIPT>', email: 'olga@example.com' },
  attendee: { name: 'Eve <a href="https://evil.example">click</a>', email: 'eve@example.com' },
  timezone: 'Europe/Paris',
  ...over,
});

const htmlOf = (message) => String(message.html);

/**
 * The user-supplied markup that must never reach the HTML unescaped. Compared
 * case-insensitively as plain text, not with a regular expression, so no
 * spelling of a tag (<SCRIPT>, <Img ...>) slips past the check.
 */
const INJECTED = ['<script', '<img', '<a href=', '<b>', '<i>'];
const injectedIn = (html) => INJECTED.filter((fragment) => html.toLowerCase().includes(fragment));

describe('confirmation emails', () => {
  it('escape names, titles, locations and notes in the HTML', async () => {
    await email.sendBookingConfirmation(booking());
    assert.equal(sent.length, 2, 'attendee and organizer');
    for (const message of sent) {
      const html = htmlOf(message);
      assert.deepEqual(injectedIn(html), [], 'no injected markup');
      assert.match(html, /Meeting with &lt;b&gt;Eve&lt;\/b&gt;/);
      assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    }
    assert.match(htmlOf(sent[0]), /Olga &lt;SCRIPT&gt;/);
    assert.match(htmlOf(sent[1]), /Eve &lt;a href=&quot;https:\/\/evil\.example&quot;&gt;click&lt;\/a&gt;/);
  });

  it("show the time in the account's timezone, in HTML and plain text", async () => {
    await email.sendBookingConfirmation(booking());
    assert.match(htmlOf(sent[0]), /10:00 AM/);
    assert.match(sent[0].text, /10:00 AM/);
    assert.match(sent[0].text, /GMT\+2|CEST/);
  });

  it('keep the subject on one line', async () => {
    await email.sendBookingConfirmation(booking({ title: 'Sync\r\nBcc: x@example.com' }));
    assert.ok(!/[\r\n]/.test(sent[0].subject), sent[0].subject);
  });
});

describe('cancellation emails', () => {
  it('escape user text and use the timezone the caller passes', async () => {
    await email.sendCancellationNotice(booking({ timezone: undefined }),
      { reason: '<b>busy</b>', cancelledBy: 'the organizer', timezone: 'Europe/Paris' });
    assert.ok(sent.length >= 1);
    const html = htmlOf(sent[0]);
    assert.deepEqual(injectedIn(html), []);
    assert.match(html, /10:00 AM/);
  });

  it('fall back to UTC, never the server timezone, when none is known', async () => {
    await email.sendCancellationNotice(booking({ timezone: undefined }), {});
    assert.match(htmlOf(sent[0]), /8:00 AM/);
  });

  it('(branded) show the account timezone and escape the title in the calendar attachment', async () => {
    await cloudEmail.sendCancellationNotice(booking({ title: 'Sync; plan, review' }), { timezone: 'Europe/Paris' });
    assert.ok(sent.length >= 1);
    assert.match(htmlOf(sent[0]), /10:00 AM/);
    assert.ok(sent[0].icalEvent.content.includes('SUMMARY:Cancelled: Sync\\; plan\\, review'), sent[0].icalEvent.content);
  });
});

describe('messages nodemailer can send', () => {
  // Build each captured message with nodemailer itself (no network): an
  // address it cannot read fails here with EENVELOPE, as it would on SMTP.
  const build = (message) =>
    realCreateTransport({ streamTransport: true, buffer: true }).sendMail(message);

  it('builds every confirmation and cancellation with the right envelope', async () => {
    await email.sendBookingConfirmation(booking());
    await email.sendCancellationNotice(booking());
    assert.ok(sent.length >= 3);
    for (const message of sent) {
      const info = await build(message);
      assert.equal(info.envelope.from, config.email.from);
      assert.equal(info.envelope.to.length, 1);
      assert.ok(['eve@example.com', 'olga@example.com'].includes(info.envelope.to[0]), info.envelope.to[0]);
    }
  });

  it('keeps a sender name with quotes and angle brackets out of the address', async () => {
    const original = config.email.fromName;
    config.email.fromName = 'Acme "Bookings" <evil@attacker.example>';
    try {
      await email.sendBookingConfirmation(booking());
      const info = await build(sent[0]);
      assert.equal(info.envelope.from, config.email.from);
      const fromHeader = info.message.toString().replace(/\r\n[ \t]+/g, ' ').split('\r\n').find((line) => line.startsWith('From:'));
      assert.ok(fromHeader.endsWith(`<${config.email.from}>`), fromHeader);
    } finally {
      config.email.fromName = original;
    }
  });
});
