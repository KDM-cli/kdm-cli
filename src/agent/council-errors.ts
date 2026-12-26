// Only these local messages may reach the dashboard. Never forward model errors or stderr.
const reasons = new Map<string, string>([
  ['missing_sdk', 'The Python runner needs the ollama package.'],
  ['offline', 'Cannot reach Ollama. Check that the service is running and its address is correct.'],
  ['model_list', 'Could not list Ollama models. Check access to the configured server.'],
  ['no_reports', 'No specialist returned a report with verified evidence.'],
  ['no_conclusion', 'The Lead SRE could not verify a cause from the available evidence.'],
  ['timeout', 'Council timed out before the review finished.'],
  ['python', 'The council could not start Python 3.'],
]);

export class CouncilError extends Error {
  constructor(code: unknown) {
    super((typeof code === 'string' && reasons.get(code)) || 'Council investigation unavailable.');
  }
}
