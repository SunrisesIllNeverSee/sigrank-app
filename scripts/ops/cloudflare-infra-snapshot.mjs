// Independent infrastructure telemetry. Never feed these counts into operator ranks.
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const CF_API = "https://api.cloudflare.com/client/v4/graphql";
const PH_API = "https://us.i.posthog.com/batch/";
export const EVENT = "cloudflare_infra_daily";
const ID = /^[a-f0-9]{32}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const count = n => Number.isSafeInteger(n) && n >= 0;

export function windowFor(day) {
  if (!DAY.test(day)) throw new Error("invalid UTC day");
  const start = new Date(day + "T00:00:00.000Z");
  if (!Number.isFinite(start.getTime()) || start.toISOString().slice(0,10) !== day) throw new Error("invalid UTC day");
  const end = new Date(start.getTime() + 86400000);
  if (end.getTime() > Date.now()) throw new Error("incomplete UTC day");
  return {day,start:start.toISOString(),end:end.toISOString()};
}

export function queries(account, zone, day) {
  if (!ID.test(account) || !ID.test(zone)) throw new Error("invalid Cloudflare scope identifiers");
  const w=windowFor(day);
  return {
    workers: `query { viewer { accounts(filter:{accountTag:"${account}"}) { workersInvocationsAdaptive(limit:100,filter:{datetime_geq:"${w.start}",datetime_lt:"${w.end}"},orderBy:[sum_requests_DESC]){dimensions{scriptName status}sum{requests errors subrequests}} } } }`,
    zone: `query { viewer { zones(filter:{zoneTag:"${zone}"}) { httpRequests1dGroups(limit:1,filter:{date:"${day}"}){dimensions{date}sum{requests cachedRequests threats bytes responseStatusMap{edgeResponseStatus requests}}} } } }`,
  };
}

async function gql(token, query, fetcher) {
  const res=await fetcher(CF_API,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({query}),signal:AbortSignal.timeout(15000),redirect:"error"});
  if(!res.ok) throw new Error("Cloudflare HTTP "+res.status);
  const data=await res.json();
  if(data.errors?.length || !data.data?.viewer) throw new Error("Cloudflare GraphQL query unavailable");
  return data.data.viewer;
}

export function normalize(day, workers, zone) {
  windowFor(day);
  const rows=workers.accounts?.[0]?.workersInvocationsAdaptive;
  const daily=zone.zones?.[0]?.httpRequests1dGroups;
  if(!Array.isArray(rows)||rows.length>=100||!Array.isArray(daily)||daily.length!==1||daily[0].dimensions?.date!==day)
    throw new Error("incomplete or truncated Cloudflare coverage");
  const aggregates=new Map();
  for(const row of rows){
    const {scriptName,status}=row.dimensions??{};
    const s=row.sum??{};
    if(typeof scriptName!=="string" || !/^[A-Za-z0-9_-]{1,128}$/.test(scriptName) || typeof status!=="string" || !/^[A-Za-z0-9_-]{1,64}$/.test(status) || ![s.requests,s.errors,s.subrequests].every(count)) throw new Error("invalid Worker aggregate");
    const prev=aggregates.get(scriptName)??{requests:0,errors:0,subrequests:0,status_counts:{}};
    prev.requests+=s.requests;prev.errors+=s.errors;prev.subrequests+=s.subrequests;
    prev.status_counts[status]=(prev.status_counts[status]??0)+s.requests;
    aggregates.set(scriptName,prev);
  }
  const s=daily[0].sum??{};
  if(![s.requests,s.cachedRequests,s.threats,s.bytes].every(count)||!Array.isArray(s.responseStatusMap)) throw new Error("invalid zone aggregate");
  const statuses={};
  for(const r of s.responseStatusMap){
    if(!Number.isInteger(r.edgeResponseStatus)||r.edgeResponseStatus<100||r.edgeResponseStatus>599||!count(r.requests)) throw new Error("invalid edge status");
    statuses[r.edgeResponseStatus]=(statuses[r.edgeResponseStatus]??0)+r.requests;
  }
  if(Object.values(statuses).reduce((a,b)=>a+b,0)!==s.requests) throw new Error("HTTP response counts do not reconcile");
  return [
    {day,source_dataset:"httpRequests1dGroups",surface_type:"zone",surface_id:"mos2es.com",requests:s.requests,cached_requests:s.cachedRequests,threats:s.threats,bytes:s.bytes,http_status_counts:statuses,edge_5xx:Object.entries(statuses).filter(([k])=>Number(k)>=500).reduce((n,[,v])=>n+v,0)},
    ...[...aggregates.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([surface_id,v])=>({day,source_dataset:"workersInvocationsAdaptive",surface_type:"worker",surface_id,...v})),
  ];
}

export async function collect({account,zone,day,token,fetcher=fetch}) {
  if(!token)throw new Error("CF_ANALYTICS_READ_TOKEN is not configured");
  const q=queries(account,zone,day);
  const [w,z]=await Promise.all([gql(token,q.workers,fetcher),gql(token,q.zone,fetcher)]);
  return normalize(day,w,z);
}

export function captureEvents(rows) {
  return rows.map(row=>{
    const hash=createHash("sha256").update([EVENT,row.day,row.surface_type,row.surface_id].join("|")).digest("hex");
    const uuid=hash.slice(0,8)+"-"+hash.slice(8,12)+"-5"+hash.slice(13,16)+"-8"+hash.slice(17,20)+"-"+hash.slice(20,32);
    return {event:EVENT,uuid,timestamp:row.day+"T00:00:00.000Z",properties:{...row,distinct_id:"cloudflare-infra-service",$process_person_profile:false,$geoip_disable:true,schema_version:1,measurement:"provider_aggregate_not_operator_activity"}};
  });
}
export async function main(args=process.argv.slice(2),env=process.env) {
  const dayArg=args.find(a=>a.startsWith("--day="));
  const day=dayArg?dayArg.slice(6):new Date(Date.now()-86400000).toISOString().slice(0,10);
  if(args.some(a=>a!=="--publish"&&!a.startsWith("--day=")))throw new Error("unknown argument");
  const rows=await collect({account:env.CF_ANALYTICS_ACCOUNT_ID,zone:env.CF_ANALYTICS_MOSES_ZONE_ID,day,token:env.CF_ANALYTICS_READ_TOKEN});
  if(args.includes("--publish")){
    const key=env.POSTHOG_KEY;
    if(!key?.startsWith("phc_"))throw new Error("POSTHOG_KEY project ingestion key required");
    const res=await fetch(PH_API,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({api_key:key,batch:captureEvents(rows)}),signal:AbortSignal.timeout(15000),redirect:"error"});
    if(!res.ok)throw new Error("PostHog capture HTTP "+res.status);
    console.log(JSON.stringify({day,published:rows.length}));
  }else console.log(JSON.stringify({day,publish:false,rows},null,2));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e.message);process.exitCode=1});
