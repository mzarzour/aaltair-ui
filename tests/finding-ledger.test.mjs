import assert from 'node:assert/strict';
import test from 'node:test';
import {capturePull, criticalChanges, publishSnapshot, liveKey} from '../lib/finding-ledger.ts';

function inventory(pairs) {
 return {apps:[{name:'App'}], aging:{items:pairs.map(([id,severity]) => ({
  id, severity, title:id, entity:'repository', issueType:'SCA', component:'package',
  branch:'main', url:'https://app.apiiro.com/risks?trigger='+id, apps:[0]
 }))}};
}
const before = inventory([['steady',0],['closed',0],['down',0],['up',1]]);
const after = inventory([['new',0],['up',0],['steady',0],['down',2]]);

test('records exact IDs including promotions, demotions and same-count turnover', () => {
 const prior = capturePull(before,'first'), next = capturePull(after,'second');
 const delta = criticalChanges(prior,next);
 assert.deepEqual(next.idsBySeverity,[['new','up','steady'],[],['down'],[]]);
 assert.deepEqual(delta.added.map(r=>[r.id,r.change]),[['new','Entered the open inventory'],['up','Previously High']]);
 assert.deepEqual(delta.removed.map(r=>[r.id,r.change]),[['closed','Left the open inventory'],['down','Now Medium']]);
 assert.deepEqual(delta.removed[0].applications,['App']);
 assert.equal(delta.previousCount - delta.removed.length + delta.added.length,delta.currentCount);
 assert.deepEqual(criticalChanges(next,next).added,[]);
});

function memoryBucket() {
 const objects = new Map();
 let revision=0;
 return {objects, head:async k=>objects.get(k), get:async k=>objects.get(k), delete:async k=>objects.delete(k),
  put:async (k,body,options={})=>{
   const existing=objects.get(k), condition=options.onlyIf;
   if(condition && (condition.etagMatches ? condition.etagMatches!==existing?.etag : existing))return null;
   const entry={etag:String(++revision),customMetadata:options.customMetadata,json:async()=>JSON.parse(body)};
   objects.set(k,entry);return entry;
  }};
}

test('bootstraps the live baseline and retains an immutable chain across empty and repeated pulls',async()=>{
 const bucket=memoryBucket();
 await bucket.put(liveKey,JSON.stringify({data:before,updatedAt:'prior'}));
 await publishSnapshot(bucket,after,[],'scope','job-1');
 const first=await bucket.head(liveKey), historyKey=first.customMetadata.findingPull;
 const snapshot=await first.json(), archive=await (await bucket.get(historyKey)).json();
 const baseline=await (await bucket.get(archive.previousKey)).json();
 assert.equal(baseline.updatedAt,'prior');assert.equal(snapshot.changes.previousCount,3);
 await publishSnapshot(bucket,inventory([]),[],'scope','job-2');
 const second=await bucket.head(liveKey);
 assert.equal((await second.json()).changes.removed.length,3);
 assert.equal((await (await bucket.get(second.customMetadata.findingPull)).json()).previousKey,historyKey);
 assert.deepEqual(await (await bucket.get(historyKey)).json(),archive);
});

test('does not replace the committed snapshot when a competing writer wins',async()=>{
 const bucket=memoryBucket();
 await publishSnapshot(bucket,before,[],null,'first');
 const first=await bucket.head(liveKey);
 assert.equal((await first.json()).changes,null);
 const put=bucket.put;
 bucket.put=(key,...args)=>key===liveKey ? null : put(key,...args);
 await assert.rejects(publishSnapshot(bucket,after,[],null,'loser'),/published first/);
 assert.equal(await bucket.head(liveKey),first);
 assert.equal(bucket.objects.size,2);
});
