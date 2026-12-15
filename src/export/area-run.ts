import type { AreaContact, AreaExport, AreaExportRequest, AreaSource } from '../contract';
import { selection } from './selection';

export async function exportAreaRun(source: AreaSource, { requestId, runId }: AreaExportRequest): Promise<AreaExport> {
  if (!requestId.trim()) throw new RangeError('Missing requestId');
  const results = await source.areaResults(runId);
  const places: AreaContact[] = [];
  for (const { place, observedAt } of results.places) {
    if (!selection.includes(place)) continue;
    const emails = selection.emailsOf(place);
    const certified = place.pec?.length ? new Set(selection.pecOf(place)) : null;
    places.push({
      key: place.key,
      name: place.title,
      website: place.website,
      emails: certified ? emails.filter((address) => !certified.has(address)) : emails,
      source: 'maps',
      observedAt,
      emailStatus: place.emailStatus,
      city: place.city,
      countryCode: place.countryCode,
    });
  }
  return { version: 1, requestId, runId, status: results.status, count: places.length, places };
}
