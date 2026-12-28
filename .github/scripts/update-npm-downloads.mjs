import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const packageName = "kdm-cli";
const apiBase = "https://api.npmjs.org/downloads/point";
const dayMs = 24 * 60 * 60 * 1000;
const apiStart = new Date(Date.UTC(2015, 0, 10));
const through = new Date();
through.setUTCHours(0, 0, 0, 0);
through.setTime(through.getTime() - dayMs);

if (through < apiStart) {
  throw new Error("The npm downloads API has no supported dates to query yet.");
}

const formatDate = date => date.toISOString().slice(0, 10);
let start = apiStart;
let total = 0;

while (start <= through) {
  const end = new Date(Math.min(start.getTime() + 499 * dayMs, through.getTime()));
  const url = `${apiBase}/${formatDate(start)}:${formatDate(end)}/${encodeURIComponent(packageName)}`;
  const response = await fetch(url, {
    headers: { "User-Agent": "kdm-cli-npm-download-badge" },
  });

  if (!response.ok) {
    throw new Error(`npm downloads request failed (${response.status}) for ${formatDate(start)}:${formatDate(end)}`);
  }

  const result = await response.json();
  if (
    result.package !== packageName ||
    !Number.isSafeInteger(result.downloads) ||
    result.downloads < 0
  ) {
    throw new Error(`Unexpected npm downloads response for ${formatDate(start)}:${formatDate(end)}`);
  }

  total += result.downloads;
  if (!Number.isSafeInteger(total)) {
    throw new Error("The cumulative npm download count exceeds the safe integer range.");
  }
  start = new Date(end.getTime() + dayMs);
}

const count = total.toLocaleString("en-US");
const valueWidth = Math.max(52, count.length * 7 + 14);
const labelWidth = 94;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${labelWidth + valueWidth}" height="20" role="img" aria-label="All-time npm downloads: ${count}">
  <title>All-time npm downloads: ${count}</title>
  <rect width="${labelWidth}" height="20" rx="3" fill="#555"/>
  <rect x="${labelWidth}" width="${valueWidth}" height="20" rx="3" fill="#cb3837"/>
  <text x="${labelWidth / 2}" y="14" fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">npm downloads</text>
  <text x="${labelWidth + valueWidth / 2}" y="14" fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">${count}</text>
</svg>
`;

const readmePath = resolve("README.md");
const monthlyBadge = "[![npm downloads](https://img.shields.io/npm/dm/kdm-cli?style=flat-square&logo=npm&color=cb3837)](https://www.npmjs.com/package/kdm-cli)";
const allTimeBadge = "[![npm all-time downloads](https://raw.githubusercontent.com/KDM-cli/kdm-cli/main/docs/npm-downloads.svg)](https://www.npmjs.com/package/kdm-cli)";
let readme = await readFile(readmePath, "utf8");

if (!readme.includes(allTimeBadge)) {
  if (!readme.includes(monthlyBadge)) {
    throw new Error("Could not find the existing npm downloads badge in README.md.");
  }
  readme = readme.replace(monthlyBadge, `${monthlyBadge}\n${allTimeBadge}`);
  await writeFile(readmePath, readme);
}

await writeFile(resolve("docs/npm-downloads.svg"), svg);
console.log(`Updated the all-time npm downloads badge through ${formatDate(through)}: ${count}`);
