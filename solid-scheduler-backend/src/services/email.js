/**
 * Email Notification Service
 *
 * Sends booking confirmations and notifications via SMTP.
 * Works with any SMTP provider. Configure host, port, and
 * credentials in .env.
 */

import nodemailer from 'nodemailer';
import config from '../config/index.js';
import { organizerRecipient } from '../cloud/models/email-verification-db.js';
import { generateICS, generateCancellationICS } from '../utils/ics.js';
import { escapeHtml as esc, singleLine } from '../utils/html.js';
import { isValidTimeZone } from '../utils/tz.js';

/**
 * The timezone to show times in: the booking's own (the account's), else
 * one passed by the caller, else UTC. Never the server's, which is not
 * where either the organizer or the attendee is.
 */
function displayTimeZone(booking, options = {}) {
  for (const tz of [booking?.timezone, options?.timezone]) {
    if (isValidTimeZone(tz)) return tz;
  }
  return 'UTC';
}

// Create reusable transporter
let transporter = null;

/**
 * The sender as an address object: nodemailer quotes the display name
 * itself, so a name holding quotes or angle brackets cannot change the
 * address (nodemailer 11 refuses a From header it cannot read as one address).
 */
const sender = () => ({ name: config.email.fromName, address: config.email.from });

/**
 * Initialize the email transporter
 * @returns {Object} Nodemailer transporter
 */
function getTransporter() {
  if (transporter) return transporter;
  
  transporter = nodemailer.createTransport({
    host: config.email.host,
    port: config.email.port,
    secure: config.email.secure,
    requireTLS: config.email.requireTLS,
    auth: config.email.user ? {
      user: config.email.user,
      pass: config.email.pass,
    } : undefined,
    // Allow self-signed certs in development
    tls: {
      rejectUnauthorized: config.nodeEnv === 'production',
    },
  });
  
  return transporter;
}

/**
 * Verify email configuration is working
 * @returns {Promise<boolean>}
 */
export async function verifyEmailConfig() {
  try {
    await getTransporter().verify();
    console.log('✓ Email configuration verified');
    return true;
  } catch (error) {
    console.warn('✗ Email configuration failed:', error.message);
    return false;
  }
}

/**
 * Send a booking confirmation email to both organizer and attendee
 * @param {Object} booking - Booking data
 * @param {Object} options - Additional options
 */
export async function sendBookingConfirmation(booking, options = {}) {
  const transport = getTransporter();
  
  const icsContent = generateICS({
    title: booking.title,
    start: new Date(booking.start),
    end: new Date(booking.end),
    description: booking.description || booking.notes,
    location: booking.location || 'Video Call',
    organizer: booking.organizer,
    attendee: booking.attendee,
    uid: booking.id,
    timezone: booking.timezone,
  });
  
  const formatDateTime = (date) => {
    return new Date(date).toLocaleString('en-US', {
      timeZone: displayTimeZone(booking, options),
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    });
  };
  
  // Email to attendee
  const attendeeEmail = {
    from: sender(),
    to: booking.attendee.email,
    subject: singleLine(`Confirmed: ${booking.title} with ${booking.organizer.name}`),
    text: `
Your meeting has been confirmed!

Meeting: ${booking.title}
With: ${booking.organizer.name}
When: ${formatDateTime(booking.start)} - ${formatDateTime(booking.end)}
${booking.location ? `Where: ${booking.location}` : ''}
${booking.notes ? `\nNotes: ${booking.notes}` : ''}

Add this event to your calendar by opening the attached .ics file.

---
Scheduled with SolidScheduler - Privacy-first scheduling
    `.trim(),
    html: `
<!DOCTYPE html>
<html>
<head>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; }
    .container { max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { background: #6366F1; color: white; padding: 30px; border-radius: 12px 12px 0 0; }
    .content { background: #f8f9fa; padding: 30px; border-radius: 0 0 12px 12px; }
    .detail-row { display: flex; padding: 12px 0; border-bottom: 1px solid #e9ecef; }
    .detail-label { color: #6c757d; width: 100px; }
    .detail-value { color: #212529; font-weight: 500; }
    .cta { display: inline-block; background: #6366F1; color: white; padding: 12px 24px; border-radius: 8px; text-decoration: none; margin-top: 20px; }
    .footer { text-align: center; padding: 20px; color: #6c757d; font-size: 14px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1 style="margin: 0; font-size: 24px;">✓ Meeting Confirmed</h1>
      <p style="margin: 10px 0 0 0; opacity: 0.9;">${esc(booking.title)}</p>
    </div>
    <div class="content">
      <div class="detail-row">
        <span class="detail-label">With</span>
        <span class="detail-value">${esc(booking.organizer.name)}</span>
      </div>
      <div class="detail-row">
        <span class="detail-label">When</span>
        <span class="detail-value">${esc(formatDateTime(booking.start))}</span>
      </div>
      <div class="detail-row">
        <span class="detail-label">Duration</span>
        <span class="detail-value">${Math.round((new Date(booking.end) - new Date(booking.start)) / 60000)} minutes</span>
      </div>
      ${booking.location ? `
      <div class="detail-row">
        <span class="detail-label">Location</span>
        <span class="detail-value">${esc(booking.location)}</span>
      </div>
      ` : ''}
      ${booking.notes ? `
      <div class="detail-row">
        <span class="detail-label">Notes</span>
        <span class="detail-value">${esc(booking.notes)}</span>
      </div>
      ` : ''}
      <p style="margin-top: 20px;">
        <strong>📎 Calendar Invite Attached</strong><br>
        Open the attached .ics file to add this event to your calendar app.
      </p>
    </div>
    <div class="footer">
      <p>🛡️ Scheduled with SolidScheduler · Privacy-first scheduling</p>
    </div>
  </div>
</body>
</html>
    `.trim(),
    attachments: [{
      filename: `${booking.title.replace(/[^a-z0-9]/gi, '-')}.ics`,
      content: icsContent,
      contentType: 'text/calendar; method=REQUEST',
    }],
    // For calendar invites, also include as alternative
    alternatives: [{
      contentType: 'text/calendar; method=REQUEST',
      content: icsContent,
    }],
  };
  
  // Email to organizer
  const organizerEmail = {
    from: sender(),
    to: booking.organizer.email,
    subject: singleLine(`New Booking: ${booking.title} with ${booking.attendee.name}`),
    text: `
You have a new booking!

Meeting: ${booking.title}
With: ${booking.attendee.name} (${booking.attendee.email})
When: ${formatDateTime(booking.start)} - ${formatDateTime(booking.end)}
${booking.location ? `Where: ${booking.location}` : ''}
${booking.notes ? `\nAttendee Notes: ${booking.notes}` : ''}

The attendee has been sent a confirmation email.

---
Scheduled with SolidScheduler - Privacy-first scheduling
    `.trim(),
    html: `
<!DOCTYPE html>
<html>
<head>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; }
    .container { max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { background: #6366F1; color: white; padding: 30px; border-radius: 12px 12px 0 0; }
    .content { background: #f8f9fa; padding: 30px; border-radius: 0 0 12px 12px; }
    .detail-row { display: flex; padding: 12px 0; border-bottom: 1px solid #e9ecef; }
    .detail-label { color: #6c757d; width: 100px; }
    .detail-value { color: #212529; font-weight: 500; }
    .footer { text-align: center; padding: 20px; color: #6c757d; font-size: 14px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1 style="margin: 0; font-size: 24px;">📅 New Booking</h1>
      <p style="margin: 10px 0 0 0; opacity: 0.9;">${esc(booking.title)}</p>
    </div>
    <div class="content">
      <div class="detail-row">
        <span class="detail-label">Attendee</span>
        <span class="detail-value">${esc(booking.attendee.name)}<br><small>${esc(booking.attendee.email)}</small></span>
      </div>
      <div class="detail-row">
        <span class="detail-label">When</span>
        <span class="detail-value">${esc(formatDateTime(booking.start))}</span>
      </div>
      <div class="detail-row">
        <span class="detail-label">Duration</span>
        <span class="detail-value">${Math.round((new Date(booking.end) - new Date(booking.start)) / 60000)} minutes</span>
      </div>
      ${booking.notes ? `
      <div class="detail-row">
        <span class="detail-label">Notes</span>
        <span class="detail-value">${esc(booking.notes)}</span>
      </div>
      ` : ''}
      <p style="margin-top: 20px; color: #6c757d;">
        ✓ A confirmation email with calendar invite has been sent to ${esc(booking.attendee.email)}
      </p>
    </div>
    <div class="footer">
      <p>🛡️ Scheduled with SolidScheduler · Privacy-first scheduling</p>
    </div>
  </div>
</body>
</html>
    `.trim(),
    attachments: [{
      filename: `${booking.title.replace(/[^a-z0-9]/gi, '-')}.ics`,
      content: icsContent,
      contentType: 'text/calendar; method=REQUEST',
    }],
  };
  
  const results = {
    attendee: null,
    organizer: null,
    errors: [],
  };
  
  // Send to attendee
  try {
    results.attendee = await transport.sendMail(attendeeEmail);
    console.log(`✓ Confirmation sent to attendee: ${booking.attendee.email}`);
  } catch (error) {
    console.error(`✗ Failed to send to attendee:`, error.message);
    results.errors.push({ recipient: 'attendee', error: error.message });
  }
  
  // Send to organizer, only at an address its owner confirmed
  if (!options.skipOrganizer && organizerRecipient(booking.organizer?.email)) {
    try {
      results.organizer = await transport.sendMail(organizerEmail);
      console.log(`✓ Notification sent to organizer: ${booking.organizer.email}`);
    } catch (error) {
      console.error(`✗ Failed to send to organizer:`, error.message);
      results.errors.push({ recipient: 'organizer', error: error.message });
    }
  }
  
  return results;
}

/**
 * Send a cancellation email
 * @param {Object} booking - Original booking data
 * @param {Object} options - Additional options
 */
export async function sendCancellationNotice(booking, options = {}) {
  const transport = getTransporter();
  
  const icsContent = generateCancellationICS({
    title: booking.title,
    start: new Date(booking.start),
    end: new Date(booking.end),
    description: booking.description || booking.notes,
    location: booking.location,
    organizer: booking.organizer,
    attendee: booking.attendee,
    uid: booking.id,
    sequence: 1,
    timezone: booking.timezone,
  });
  
  const formatDateTime = (date) => {
    return new Date(date).toLocaleString('en-US', {
      timeZone: displayTimeZone(booking, options),
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  };
  
  const cancellationReason = options.reason || 'This meeting has been cancelled.';
  const cancelledBy = options.cancelledBy || 'the organizer';
  
  const emailContent = {
    from: sender(),
    subject: singleLine(`Cancelled: ${booking.title}`),
    text: `
Meeting Cancelled

The following meeting has been cancelled by ${cancelledBy}:

Meeting: ${booking.title}
Originally scheduled: ${formatDateTime(booking.start)}

${cancellationReason}

---
SolidScheduler - Privacy-first scheduling
    `.trim(),
    html: `
<!DOCTYPE html>
<html>
<head>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; }
    .container { max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { background: #dc3545; color: white; padding: 30px; border-radius: 12px 12px 0 0; }
    .content { background: #f8f9fa; padding: 30px; border-radius: 0 0 12px 12px; }
    .detail-row { display: flex; padding: 12px 0; border-bottom: 1px solid #e9ecef; }
    .detail-label { color: #6c757d; width: 100px; }
    .detail-value { color: #212529; font-weight: 500; text-decoration: line-through; }
    .footer { text-align: center; padding: 20px; color: #6c757d; font-size: 14px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1 style="margin: 0; font-size: 24px;">✗ Meeting Cancelled</h1>
      <p style="margin: 10px 0 0 0; opacity: 0.9;">${esc(booking.title)}</p>
    </div>
    <div class="content">
      <p>This meeting has been cancelled by ${esc(cancelledBy)}.</p>
      <div class="detail-row">
        <span class="detail-label">Was</span>
        <span class="detail-value">${esc(formatDateTime(booking.start))}</span>
      </div>
      ${cancellationReason !== 'This meeting has been cancelled.' ? `
      <div class="detail-row">
        <span class="detail-label">Reason</span>
        <span class="detail-value" style="text-decoration: none;">${esc(cancellationReason)}</span>
      </div>
      ` : ''}
      <p style="margin-top: 20px; color: #6c757d;">
        📎 A calendar cancellation is attached to update your calendar.
      </p>
    </div>
    <div class="footer">
      <p>🛡️ Scheduled with SolidScheduler · Privacy-first scheduling</p>
    </div>
  </div>
</body>
</html>
    `.trim(),
    attachments: [{
      filename: `cancelled-${booking.title.replace(/[^a-z0-9]/gi, '-')}.ics`,
      content: icsContent,
      contentType: 'text/calendar; method=CANCEL',
    }],
    alternatives: [{
      contentType: 'text/calendar; method=CANCEL',
      content: icsContent,
    }],
  };
  
  const results = {
    attendee: null,
    organizer: null,
    errors: [],
  };
  
  // Send to attendee
  try {
    results.attendee = await transport.sendMail({
      ...emailContent,
      to: booking.attendee.email,
    });
    console.log(`✓ Cancellation sent to attendee: ${booking.attendee.email}`);
  } catch (error) {
    console.error(`✗ Failed to send cancellation to attendee:`, error.message);
    results.errors.push({ recipient: 'attendee', error: error.message });
  }
  
  // Send to organizer, only at an address its owner confirmed
  if (!options.skipOrganizer && organizerRecipient(booking.organizer?.email)) {
    try {
      results.organizer = await transport.sendMail({
        ...emailContent,
        to: booking.organizer.email,
      });
      console.log(`✓ Cancellation sent to organizer: ${booking.organizer.email}`);
    } catch (error) {
      console.error(`✗ Failed to send cancellation to organizer:`, error.message);
      results.errors.push({ recipient: 'organizer', error: error.message });
    }
  }
  
  return results;
}

/**
 * Send a reminder email
 * @param {Object} booking - Booking data
 * @param {string} recipientType - 'attendee' or 'organizer'
 */
export async function sendReminder(booking, recipientType = 'attendee') {
  const transport = getTransporter();
  const recipient = recipientType === 'attendee' ? booking.attendee : booking.organizer;
  // An organizer is only emailed at an address they confirmed
  if (recipientType !== 'attendee' && !organizerRecipient(recipient?.email)) return null;
  const otherParty = recipientType === 'attendee' ? booking.organizer : booking.attendee;
  
  const formatDateTime = (date) => {
    return new Date(date).toLocaleString('en-US', {
      timeZone: displayTimeZone(booking),
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  };
  
  const email = {
    from: sender(),
    to: recipient.email,
    subject: singleLine(`Reminder: ${booking.title} - ${formatDateTime(booking.start)}`),
    text: `
Meeting Reminder

You have an upcoming meeting:

${booking.title}
With: ${otherParty.name}
When: ${formatDateTime(booking.start)}
${booking.location ? `Where: ${booking.location}` : ''}

---
SolidScheduler - Privacy-first scheduling
    `.trim(),
    html: `
<!DOCTYPE html>
<html>
<body style="font-family: -apple-system, sans-serif; padding: 20px;">
  <div style="max-width: 600px; margin: 0 auto; background: #6366F1; padding: 2px; border-radius: 14px;">
    <div style="background: white; border-radius: 12px; padding: 30px;">
      <h2 style="color: #6366F1; margin-top: 0;">Meeting Reminder</h2>
      <h3 style="margin-bottom: 5px;">${esc(booking.title)}</h3>
      <p style="color: #666; margin-top: 5px;">with ${esc(otherParty.name)}</p>
      <p style="font-size: 18px; color: #333;"><strong>${esc(formatDateTime(booking.start))}</strong></p>
      ${booking.location ? `<p>📍 ${esc(booking.location)}</p>` : ''}
      <p style="text-align: center; color: #6c757d; font-size: 14px; margin-top: 20px;">🛡️ Scheduled with SolidScheduler · Privacy-first scheduling</p>
    </div>
  </div>
</body>
</html>
    `.trim(),
  };
  
  return await transport.sendMail(email);
}

export default {
  verifyEmailConfig,
  sendBookingConfirmation,
  sendCancellationNotice,
  sendReminder,
};
