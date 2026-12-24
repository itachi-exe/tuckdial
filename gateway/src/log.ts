/** Only fixed event names, our own random IDs and error class names. Never messages: they can carry inputs. */
export function log(event: string, id?: string, error?: unknown): void {
  const name = error instanceof Error ? error.name : error ? "unknown" : undefined;
  console.log(JSON.stringify({ at: new Date().toISOString(), event, id, error: name }));
}
