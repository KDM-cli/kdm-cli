import { spawn } from 'node:child_process';

/** Command that opens a link with the default browser. No shell is involved, so the link needs no quoting. */
function openerFor(platform: NodeJS.Platform): [file: string, ...args: string[]] {
  if (platform === 'darwin') return ['open'];
  if (platform === 'win32') return ['rundll32', 'url.dll,FileProtocolHandler'];
  return ['xdg-open'];
}

/**
 * Opens a link in the default browser. A machine without one is not an error, since the
 * caller also prints the link.
 * @param url Address to open.
 */
export function openBrowser(url: string): void {
  const [file, ...args] = openerFor(process.platform);
  const child = spawn(file, [...args, url], { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}
