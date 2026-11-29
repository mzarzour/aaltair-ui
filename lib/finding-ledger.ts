export const liveKey = 'altair/hosted-snapshot.json';
const levels = ['Critical', 'High', 'Medium', 'Low'];

type Finding = {
 id: string; severity: number; title: string; component: string; issueType: string;
 entity: string; branch: string; url: string; apps: number[];
};
type Inventory = {
 apps: {name: string}[];
 aging: {items: Finding[]};
};
type Critical = Pick<Finding, 'id' | 'title' | 'component' | 'issueType' | 'entity' | 'branch' | 'url'> & {applications: string[]};
type Pull = {updatedAt: string; idsBySeverity: string[][]; criticals: Critical[]};

export function capturePull(data: Inventory, updatedAt: string): Pull {
 const idsBySeverity: string[][] = levels.map(() => []);
 const criticals: Critical[] = [];
 for (const finding of data.aging.items) {
  idsBySeverity[finding.severity].push(finding.id);
  if (finding.severity === 0) {
   const {id, title, component, issueType, entity, branch, url} = finding;
   criticals.push({id, title, component, issueType, entity, branch, url, applications: finding.apps.map(i => data.apps[i].name)});
  }
 }
 return {updatedAt, idsBySeverity, criticals};
}

export function criticalChanges(previous: Pull, current: Pull) {
 function differences(from: Pull, against: Pull, added: boolean) {
  const severity = new Map<string, number>();
  against.idsBySeverity.forEach((ids, level) => ids.forEach(id => severity.set(id, level)));
  return from.criticals.filter(row => severity.get(row.id) !== 0).map(row => {
   const level = severity.get(row.id);
   const change = level === undefined
    ? (added ? 'Entered the open inventory' : 'Left the open inventory')
    : (added ? 'Previously ' : 'Now ') + levels[level];
   return {...row, change};
  });
 }
 return {
  previousAt: previous.updatedAt, currentAt: current.updatedAt,
  previousCount: previous.criticals.length, currentCount: current.criticals.length,
  added: differences(current, previous, true), removed: differences(previous, current, false)
 };
}

export async function publishSnapshot(bucket: R2Bucket, data: Inventory, catalog: unknown, configEtag: string | null, job: string) {
 const head = await bucket.head(liveKey);
 let previousKey = head?.customMetadata?.findingPull;
 let previous: Pull | null = null;
 const jsonOptions = {httpMetadata: {contentType: 'application/json'}};
 if (previousKey) {
  const archive = await bucket.get(previousKey);
  if (!archive) throw Error('Previous finding ID archive is unavailable.');
  previous = await archive.json<Pull>();
 } else if (head) {
  // Bootstrap from the actual last publication, including installations predating ID archives.
  const legacy = await bucket.get(liveKey);
  if (!legacy || legacy.etag !== head.etag) throw Error('The published snapshot changed. Retry refresh.');
  const snapshot = await legacy.json<{data: Inventory; updatedAt: string}>();
  previous = capturePull(snapshot.data, snapshot.updatedAt);
  previousKey = 'altair/finding-pulls/baseline-' + head.etag + '.json';
  await bucket.put(previousKey, JSON.stringify(previous), jsonOptions);
 }
 const updatedAt = new Date().toISOString();
 const current = capturePull(data, updatedAt);
 const archiveKey = 'altair/finding-pulls/' + updatedAt + '-' + crypto.randomUUID() + '.json';
 await bucket.put(archiveKey, JSON.stringify({...current, previousKey: previousKey ?? null}), jsonOptions);
 const changes = previous ? criticalChanges(previous, current) : null;
 // The live pointer commits this pull and its comparison together. Only one competing writer can win.
 const stored = await bucket.put(liveKey, JSON.stringify({updatedAt, data, catalog, changes, configEtag}), {
  ...jsonOptions, customMetadata: {findingPull: archiveKey, job, updatedAt, findings: String(data.aging.items.length)},
  onlyIf: head ? {etagMatches: head.etag} : {etagDoesNotMatch: '*'}
 });
 if (!stored) {
  await bucket.delete(archiveKey);
  throw Error('Another refresh published first. Retry refresh.');
 }
 return updatedAt;
}
