import nodemailer from 'nodemailer';
import { getConfig, getSMTPSettings } from '../utils/config';
import { logger } from '../utils/logger';

interface Alert {
  id: string; // resource_type:resource_name:failure_type
  message: string;
  type: 'pod' | 'container';
  severity: 'critical' | 'warning' | 'info';
}

// In-memory cooldown tracker: ID -> timestamp
const cooldownTracker = new Map<string, number>();

// Evict expired entries when map exceeds this size to prevent unbounded growth
const EVICTION_THRESHOLD = 500;

const sendDiscordNotification = async (alert: Alert) => {
  const { discord_webhook } = getConfig();
  if (!discord_webhook) return;

  const color = alert.severity === 'critical' ? 0xFF0000 : alert.severity === 'warning' ? 0xFFAA00 : 0x00AAFF;

  try {
    const response = await fetch(discord_webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embeds: [{
          title: `KDM Alert: ${alert.type.toUpperCase()} Failure`,
          description: alert.message,
          color: color,
          timestamp: new Date().toISOString(),
          footer: { text: 'KDM Monitoring' },
        }],
      }),
    });
    if (response && !response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    logger.error(`Discord notification failed: ${(error as Error).message}`);
  }
};

const sendEmailNotification = async (alert: Alert) => {
  const settings = getSMTPSettings();
  if (!settings.host || !settings.auth.user || !settings.auth.pass || !settings.to) {
    return;
  }

  const transporter = nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.port === 465,
    auth: settings.auth,
  });

  try {
    await transporter.sendMail({
      from: `"KDM Monitor" <${settings.auth.user}>`,
      to: settings.to,
      subject: `[KDM ${alert.severity.toUpperCase()}] ${alert.type} Failure: ${alert.id.split(':')[1]}`,
      text: alert.message,
      html: `<div style="font-family: sans-serif;">
               <h2 style="color: ${alert.severity === 'critical' ? 'red' : 'orange'};">KDM Alert</h2>
               <p><strong>Type:</strong> ${alert.type}</p>
               <p><strong>Resource:</strong> ${alert.id.split(':')[1]}</p>
               <p><strong>Message:</strong> ${alert.message}</p>
               <hr/>
               <p><small>Sent by KDM CLI Monitoring</small></p>
             </div>`,
    });
  } catch (error) {
    logger.error(`Email notification failed: ${(error as Error).message}`);
  }
};

export const triggerAlert = async (alert: Alert, options?: { force?: boolean }) => {
  const now = Date.now();
  const { alert_cooldown = 300, notification_service, discord_webhook } = getConfig(); // Default 5 minutes
  // An explicit choice of service wins over credentials left from an earlier setup.
  const uses = (service: string) => !notification_service || notification_service === service;
  const smtp = getSMTPSettings();
  const discord = uses('discord') && !!discord_webhook;
  const email = uses('email') && !!(smtp?.host && smtp.auth.user && smtp.auth.pass && smtp.to);
  // Nothing would be sent. Announcing an alert here only breaks up tables and dashboards.
  if (!discord && !email) return;
  const cooldownMs = alert_cooldown * 1000;

  const lastAlert = cooldownTracker.get(alert.id);
  if (!options?.force && lastAlert && (now - lastAlert) < cooldownMs) {
    return; // Still in cooldown
  }

  cooldownTracker.set(alert.id, now);

if (cooldownTracker.size > EVICTION_THRESHOLD) {
  // First remove entries that are definitely past cooldown
  for (const [id, ts] of cooldownTracker) {
    if (now - ts >= cooldownMs) cooldownTracker.delete(id);
  }

  // Hard cap: if we still exceed the threshold, evict the oldest entries.
  // (Map iteration preserves insertion order.)
  while (cooldownTracker.size > EVICTION_THRESHOLD) {
    const oldestId = cooldownTracker.keys().next().value as string | undefined;
    if (!oldestId) break;
    cooldownTracker.delete(oldestId);
  }
}

  logger.info(`Triggering alert for ${alert.id}: ${alert.message}`);

  await Promise.allSettled([
    discord && sendDiscordNotification(alert),
    email && sendEmailNotification(alert),
  ]);
};
