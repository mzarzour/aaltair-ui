import dashboard from '../data/dashboard.html?raw';
import fallbackCatalog from '../data/application-catalog.json';
import {hostedSnapshot} from '../lib/hosted-refresh';
import {readConfig} from '../lib/refresh-config';
import {projectDashboard} from '../lib/project-dashboard';
export const dynamic = 'force-dynamic';
export async function GET() {
 try {
  const {config,etag}=await readConfig();
  const pattern=/(<script type="application\/json" id="dashboard-data">)([\s\S]*?)(<\/script>)/;
  const hosted=await hostedSnapshot();
  const catalog=hosted?.catalog||fallbackCatalog;
  const source=hosted?.data||JSON.parse(dashboard.match(pattern)![2]);
  const data=projectDashboard(source,config);
  data.criticalChanges = hosted?.configEtag === etag ? hosted.changes : null;
  const apps=data.apps.length, repos=new Set(data.apps.flatMap((a:any)=>a.repositories.map((r:any)=>r.repositoryUrl))).size;
  const relations=data.apps.reduce((n:number,a:any)=>n+a.repositories.length,0);
  let html=dashboard.replace(pattern,(_,start,end,close)=>start+JSON.stringify(data).replace(/</g,'\\u003c')+close);
  html=html.replace(/\b\d+ applications/g,`${apps} applications`).replace(/\b\d+ repositories/g,`${repos} repositories`).replace(/\b\d+ repos\b/g,`${repos} repos`).replace(/\b\d+ repository relationships/g,`${relations} repository relationships`);
  const pending=config.applications.some((name:string)=>{
   const snap=source.apps.find((a:any)=>a.name.toLowerCase()===name.toLowerCase());
   if(!snap)return true;
   const requested=config.repositorySelections?.[name];
   const urls=Array.isArray(requested)?requested:catalog.find(a=>a.name.toLowerCase()===name.toLowerCase())?.repositories.map(r=>r.repositoryUrl)||[];
   const token=!Object.hasOwn(config.repositorySelections||{},name)&&config.repositoryFilters?.[name];
   return urls.filter((url:string)=>!token||url.split('/').pop()!.toLowerCase().includes(token.toLowerCase())).some((url:string)=>!snap.repositories.some((r:any)=>r.repositoryUrl===url));
  });
  const notice=pending?'Saved selections are applied. Newly selected applications or repositories without snapshot data will appear after the next refresh.':'Home and Aging reflect your saved application and repository selections.';
  html=html.replace('<main id="home-page">',`<p class="small" role="status" id="selection-status">${notice}</p><main id="home-page">`);
  const pulledAt = new Date(hosted?.updatedAt || source.resolved?.asOf || source.history?.asOf || NaN);
  const pullTime = Number.isFinite(pulledAt.getTime())
   ? `<time id="home-pull-time" datetime="${pulledAt.toISOString()}">${pulledAt.toLocaleString('en-US', {
      timeZone: 'Etc/GMT+6', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit'
     })} CST</time>`
   : '<span>Last pull time unavailable</span>';
  html = html.replace('<time id="home-pull-time"></time>', pullTime);
  if (hosted?.updatedAt) {
   const published = new Date(hosted.updatedAt);
   const timestamp = published.toLocaleString('en-US', {
    timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
   });
   html = html.replaceAll('<time class="last-refresh" hidden></time>',
    `<time class="last-refresh" datetime="${published.toISOString()}">Last refreshed · ${timestamp}</time>`);
   html = html.replace(/Updated · [^<]*/, 'Updated · '+timestamp);
  }
  return new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
 } catch {
  return new Response('Unable to load the saved application scope. Please reload shortly.',{status:503,headers:{'Cache-Control':'no-store'}});
 }
}
