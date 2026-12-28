import { clearNotificationCredentials, setConfig } from '../utils/config';

/** Address of a Discord webhook, including its id and token. */
export const DISCORD_WEBHOOK = /^https:\/\/(?:ptb\.|canary\.)?discord\.com\/api\/webhooks\/\d+\/[\w-]+$/;

/** Email server for alerts. The password only comes from KDM_SMTP_PASSWORD. */
export interface EmailSettings { host: string; port: number; user: string; to: string }

/** Stops notifications and forgets their credentials. */
export function disableNotifications(): void {
  clearNotificationCredentials();
  setConfig('notification_service', 'none');
}

/**
 * Sends alerts to Discord.
 * @param webhook Webhook address. It is a secret.
 */
export function saveDiscord(webhook: string): void {
  clearNotificationCredentials();
  setConfig('discord_webhook', webhook);
  setConfig('notification_service', 'discord');
}

/**
 * Sends alerts by email.
 * @param settings Email server, sender and recipient.
 */
export function saveEmail({ host, port, user, to }: EmailSettings): void {
  clearNotificationCredentials();
  setConfig('email_host', host);
  setConfig('email_port', port);
  setConfig('email_user', user);
  setConfig('email_to', to);
  setConfig('notification_service', 'email');
}
