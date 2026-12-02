import {test} from "node:test";
import assert from "node:assert/strict";
import {normalize,captureEvents,queries,collect} from "../../scripts/ops/cloudflare-infra-snapshot.mjs";
const day="2026-12-01";
const w={accounts:[{workersInvocationsAdaptive:[
 {dimensions:{scriptName:"ledger-ingest",status:"success"},sum:{requests:30,errors:0,subrequests:0}},
 {dimensions:{scriptName:"ledger-ingest",status:"exceededResources"},sum:{requests:2,errors:2,subrequests:1}}
]}]};
const z={zones:[{httpRequests1dGroups:[{dimensions:{date:day},sum:{requests:10,cachedRequests:0,threats:1,bytes:100,responseStatusMap:[{edgeResponseStatus:200,requests:8},{edgeResponseStatus:403,requests:1},{edgeResponseStatus:502,requests:1}]}}]}]};
test("separate worker and zone populations; preserve native metrics",()=>{
 const rows=normalize(day,w,z);assert.equal(rows.length,2);assert.equal(rows[0].edge_5xx,1);assert.equal(rows[1].requests,32);assert.equal(rows[1].errors,2);assert.equal(rows[1].status_counts.exceededResources,2);
 const events=captureEvents(rows);assert.equal(events[0].properties.$process_person_profile,false);assert.equal(events[0].event,"cloudflare_infra_daily");assert.notEqual(events[0].uuid,events[1].uuid);assert.equal(events[0].uuid,captureEvents(rows)[0].uuid);
});
test("fails closed on incomplete coverage and inconsistent totals",()=>{
 assert.throws(()=>normalize(day,{accounts:[]},z),/coverage/);
 assert.throws(()=>normalize(day,w,{zones:[{httpRequests1dGroups:[]}]}),/coverage/);
 const bad=structuredClone(z);bad.zones[0].httpRequests1dGroups[0].sum.requests=11;
 assert.throws(()=>normalize(day,w,bad),/reconcile/);
});
test("scope and completed UTC day enforced",()=>{
 assert.throws(()=>queries("invalid","b".repeat(32),day),/scope/);
 assert.throws(()=>queries("a".repeat(32),"b".repeat(32),"2099-01-01"),/incomplete/);
});
test("GraphQL error not interpreted as zero",async()=>{
 await assert.rejects(collect({account:"a".repeat(32),zone:"b".repeat(32),day,token:"fixture",fetcher:async()=>new Response(JSON.stringify({errors:[{message:"denied"}]}),{status:200})}),/unavailable/);
});
