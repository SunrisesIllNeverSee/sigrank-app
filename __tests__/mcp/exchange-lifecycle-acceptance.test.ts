// @vitest-environment node
/**
 * EX-10: isolated reference lifecycle using the actual routes, MCP SDK transport,
 * dispatcher and Signal services. In-memory Supabase boundary; no network, real
 * credentials, PostHog writes, payment, or production records.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { generateKeyPairSync } from "node:crypto";

const h = vi.hoisted(() => {
  type Row = Record<string, any>;
  const tables = new Map<string, Row[]>();
  let n = 0;
  function rows(table: string) {
    if (!tables.has(table)) tables.set(table, []);
    return tables.get(table)!;
  }
  function from(table: string) {
    let op = "select";
    let payload: Row | Row[] = {};
    const predicates: ((r: Row) => boolean)[] = [];
    let order: { key: string; ascending: boolean }[] = [];
    let max = Infinity;
    let head = false;
    let done: Promise<any> | undefined;
    function execute(single: boolean) {
      if (done) return done;
      done = Promise.resolve().then(() => {
        let result = rows(table).filter(r => predicates.every(p => p(r)));
        if (op === "insert") {
          result = (Array.isArray(payload) ? payload : [payload]).map(r => ({
            id: "00000000-0000-4000-8000-" + String(++n).padStart(12,"0"),
            created_at: new Date().toISOString(), ...structuredClone(r),
          }));
          rows(table).push(...result);
        } else if (op === "update") {
          for (const r of result) Object.assign(r, structuredClone(payload));
        } else if (op === "delete") {
          tables.set(table, rows(table).filter(r => !result.includes(r)));
        }
        const count = result.length;
        if (order.length) result = [...result].sort((a,b) => {
          for (const o of order) {
            const cmp = a[o.key] < b[o.key] ? -1 : a[o.key] > b[o.key] ? 1 : 0;
            if (cmp) return o.ascending ? cmp : -cmp;
          }
          return 0;
        });
        result = result.slice(0,max);
        if (single && result.length > 1) return { data:null,count,error:{ message:"non-unique fixture query" } };
        return { data: head ? null : structuredClone(single ? result[0] ?? null : result),count,error:null };
      });
      return done;
    }
    const q = {
      select: (_columns?:string, options?:{head?:boolean}) => {head=!!options?.head;return q;},
      eq: (k:string,v:unknown)=>{predicates.push(r=>r[k]===v);return q;},
      neq: (k:string,v:unknown)=>{predicates.push(r=>r[k]!==v);return q;},
      in: (k:string,v:unknown[])=>{predicates.push(r=>v.includes(r[k]));return q;},
      order: (key:string,opts?:{ascending?:boolean})=>{order.push({key,ascending:opts?.ascending!==false});return q;},
      limit: (v:number)=>{max=v;return q;},
      insert: (v:Row|Row[])=>{op="insert";payload=v;return q;},
      update: (v:Row)=>{op="update";payload=v;return q;},
      delete: ()=>{op="delete";return q;},
      maybeSingle: ()=>execute(true),
      single: ()=>execute(true),
      then: (ok:(v:any)=>any,bad:(e:any)=>any)=>execute(false).then(ok,bad),
    };
    return q;
  }
  return { tables, rows, from, captured:vi.fn(async()=>{}), reset:()=>{tables.clear();n=0;} };
});
vi.mock("@supabase/supabase-js", () => ({createClient:()=>({from:h.from})}));
vi.mock("@/lib/infra/posthog/server", () => ({captureServer:h.captured,captureExceptionServer:vi.fn(async()=>{})}));
vi.mock("@/lib/infra/distributed-rate-limit", () => ({
  checkDistributedRateLimit:vi.fn(async()=>({ok:true,retryAfter:0,limit:120,remaining:119,reset:60})),
  distributedRateLimitHeaders:()=>({}),
}));
vi.mock("@/lib/exchange/rate-limit", () => ({rateLimitAllowAsync:vi.fn(async()=>true)}));
vi.mock("@/lib/exchange/agent-notifications", () => ({notifyAgent:vi.fn(async()=>{})}));

import { POST as rpcPost } from "@/app/api/exchange/mcp/route";
import { POST as register } from "@/app/api/exchange/agents/route";
import { POST as verify } from "@/app/internal/exchange/signal-verifications/route";
import { POST as qualify } from "@/app/internal/exchange/signal-qualifications/route";
import { createSignal, publishSignal, createRevision, getSignal } from "@/lib/exchange/signal-server";
import { ExchangeSignalInputSchema } from "@/lib/exchange-gateway/src/signal-schema";
import { computeRevisionHash } from "@/lib/exchange-gateway/src/signal-revision";
import { hashSecret } from "@/lib/exchange/server";

const base = "https://signalaf.com";
const fixtureKey = "fixture-company-only";
const otherKey = "fixture-other-company-only";
const company = { id:"00000000-0000-4000-8000-000000000001",domain:"signalaf.com",verification_status:"verified",admin_key_hash:hashSecret(fixtureKey) };
const request = (path:string, body:unknown, headers:Record<string,string>={}) => new NextRequest(base+path,{
  method:"POST", headers:{"content-type":"application/json","accept":"application/json, text/event-stream","user-agent":"exchange-closure-smoke-probe/1", "x-forwarded-for":"192.0.2.20",...headers},
  body:JSON.stringify(body),
});
const payload = (required_fields:string[]=["findings"]) => ExchangeSignalInputSchema.parse({
  schema_version:"exchange-signal/1.0",type:"verification",title:"Synthetic documentation verification",
  summary:"Isolated reference workflow fixture.",description:"Inspect a fixture document only; no real work or payment.",
  desired_outcome:{kind:"finding",description:"Fixture result"},
  scope:{included:["synthetic fixture only"]},constraints:{},participation:{visibility:"public",eligibility:"open",anonymous_attempts:false,maximum_attempts_per_actor:3},
  submission:{accepted_media_types:["application/json"],required_fields,maximum_bytes:1024},
  verification:{mode:"manual",verifier:{verifier_id:"fixture-steward",version:"1",digest:"fixture-rubric-digest",runtime:"manual"},inputs:{signal_revision_hash:"bind_to_attempt_revision"},checks:[{check_id:"fixture",description:"A findings field exists",required:true}],result_contract:{outcomes:["passed","failed"],score_range:{minimum:0,maximum:100},passing_score:100}},
  consideration:{mode:"negotiable",advertised:false,creates_obligation:false},
  follow_on:{mode:"proposal_allowed",qualification_required:true,commitment_automatic:false,authorization_automatic:false},
  timestamps:{created_at:"2026-12-02T00:00:00Z"},
});
beforeEach(()=>{
  h.reset();h.captured.mockClear();
  process.env.NEXT_PUBLIC_SUPABASE_URL="http://fixture.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY="fixture-only";
  delete process.env.EXCHANGE_REFERENCE_ADMIN_KEY;
  process.env.EXCHANGE_QUALIFICATION_SIGNING_KEY = generateKeyPairSync("ed25519").privateKey.export({type:"pkcs8",format:"der"}).toString("base64");
  h.rows("exchange_companies").push(company,{...company,id:"00000000-0000-4000-8000-000000000002",domain:"other.example",admin_key_hash:hashSecret(otherKey)});
});

async function rpc(version:string,method:string,params:Record<string,unknown>,key?:string) {
  const modern=version==="2026-07-28";
  const envelope=modern?{...params,_meta:{"io.modelcontextprotocol/protocolVersion":version,"io.modelcontextprotocol/clientCapabilities":{}}}:params;
  const res=await rpcPost(request("/api/exchange/mcp",{jsonrpc:"2.0",id:1,method,params:envelope},{
    "MCP-Protocol-Version":version,...(modern?{"MCP-Method":method,...(typeof params.name==="string"?{"MCP-Name":params.name}:{})}:{}),...(key?{"x-exchange-agent-key":key}:{})
  }));
  const text=await res.text();
  const j=JSON.parse(text.match(/^data:\s*(.+)$/m)?.[1]??text);
  expect(res.status,JSON.stringify(j)).toBe(200);
  expect(j.error).toBeUndefined();
  return j.result;
}
async function tool(version:string,name:string,args:Record<string,unknown>={},key?:string) {
  const result=await rpc(version,"tools/call",{name,arguments:args},key);
  if (!result.content?.length) return result; // scope denial result
  expect(result.isError??false,JSON.stringify(result)).toBe(false);
  return JSON.parse(result.content[0].text);
}
describe("EX-10 isolated end-to-end participation",()=>{
  for(const version of ["2025-11-25","2026-07-28"]) it(version+" registration, attempt, independent verification, qualification and proposal",async()=>{
    const reg=await register(request("/api/exchange/agents",{displayName:"Synthetic acceptance agent",capabilities:["documentation"]}));
    expect(reg.status).toBe(201);
    const identity=await reg.json();const key=identity.agent_key;
    expect(h.rows("exchange_agents")[0].agent_key_hash).toBe(hashSecret(key));
    const anon=await rpc(version,"tools/list",{});
    expect(anon.tools.map((t:any)=>t.name)).toContain("exchange_how_to_participate");
    expect(anon.tools).toHaveLength(8);
    const keyed=await rpc(version,"tools/list",{},key);
    expect(keyed.tools).toHaveLength(12);
    const guide=await tool(version,"exchange_how_to_participate");
    expect(guide.outcome).toBe("participation_guidance");
    expect((await tool(version,"exchange_list_signals")).outcome).toBe("signals_empty");

    const original=payload();
    const create=await createSignal({publisherDomain:"signalaf.com",stewardDomain:"signalaf.com",signal:original,keyId:"fixture"});
    const signal_id=create.signal_id;
    const published=await publishSignal({signalId:signal_id,publisherDomain:"signalaf.com",stewardDomain:"signalaf.com",signal:original,keyId:"fixture"});
    const list=await tool(version,"exchange_list_signals");
    expect(list.outcome).toBe("signals_found");
    expect(list.signals[0].revision_hash).toBe(published.revision_hash);
    const detail=await tool(version,"exchange_get_signal",{signal_id});
    expect(detail.signal.revision_hash).toBe(published.revision_hash);
    expect(computeRevisionHash(detail.signal)).toBe(published.revision_hash);
    const denied=await tool(version,"exchange_create_attempt",{signal_id,idempotency_key:"denied"});
    expect(denied.required_scope).toBe("exchange:attempt");

    const started=await tool(version,"exchange_create_attempt",{signal_id,idempotency_key:"attempt-1",declarations:{constraints_observed:true,unauthorized_actions_taken:false}},key);
    expect(started.outcome).toBe("created");
    expect(started.signal_revision_hash).toBe(published.revision_hash);
    const attempt_id=started.resource_id;
    const vr={attempt_id,signal_revision_hash:published.revision_hash,verifier:original.verification.verifier,status:"passed",result:{score:100},result_digest:"fixture-result",environment_digest:"fixture-environment",signature:"fixture-attestation-not-real-signature",traffic_class:"controlled"};
    const verifier=(body:Record<string,unknown>,domain="signalaf.com",companyKey=fixtureKey)=>verify(request("/internal/exchange/signal-verifications",body,{"x-exchange-domain":domain,"x-exchange-company-key":companyKey}));
    expect((await verifier(vr)).status).toBe(409); // cannot verify an unsubmitted attempt

    // Material revision after attempt creation: existing attempt retains old submission contract.
    const revision2=await createRevision({signalId:signal_id,publisherDomain:"signalaf.com",stewardDomain:"signalaf.com",signal:payload(["new_required_field"]),keyId:"fixture"});
    expect(revision2.revision_hash).not.toBe(published.revision_hash);
    const submit=await tool(version,"exchange_submit_attempt",{signal_id,attempt_id,idempotency_key:"submit-1",media_type:"application/json",body:JSON.stringify({findings:["synthetic result"]})},key);
    expect(submit.outcome).toBe("submitted");
    const premature=await tool(version,"exchange_create_proposal_from_attempt",{signal_id,attempt_id,idempotency_key:"premature"},key);
    expect(premature.outcome).toBe("not_verified");
    expect((await verifier(vr,"other.example",otherKey)).status).toBe(403);
    expect((await verifier({...vr,signal_revision_hash:revision2.revision_hash})).status).toBe(409);
    expect((await verifier({...vr,verifier:{...original.verification.verifier,digest:"wrong"}})).status).toBe(409);
    expect((await verifier({...vr,traffic_class:"internal"})).status).toBe(400);
    const approved=await verifier(vr);
    expect(approved.status).toBe(201);
    const verification=await approved.json();
    expect(verification.authoritative_for_exchange_state).toBe(false);
    const owned=await tool(version,"exchange_get_attempt",{signal_id,attempt_id},key);
    expect(owned.attempt.status).toBe("verified");
    expect(owned.verification.signal_revision_hash).toBe(published.revision_hash);
    const wrong=await tool(version,"exchange_get_attempt",{signal_id,attempt_id},"forged-fixture-key");
    expect(wrong.outcome).toBe("auth_error");
    expect((await tool(version,"exchange_get_attempt",{signal_id,attempt_id})).outcome).toBe("auth_required");

    // Actual authenticated Steward issuance, not an agent tool.
    const issue=(body:Record<string,unknown>,domain="signalaf.com",companyKey=fixtureKey)=>qualify(request("/internal/exchange/signal-qualifications",body,{"x-exchange-domain":domain,"x-exchange-company-key":companyKey}));
    const body={attempt_id,verification_id:verification.verification_id};
    expect((await qualify(request("/internal/exchange/signal-qualifications",body))).status).toBe(401);
    expect((await issue(body,"other.example",otherKey)).status).toBe(403);
    expect((await issue(body,"signalaf.com","invalid-key")).status).toBe(403);
    h.rows("signal_attempts")[0].status="submitted";
    expect((await issue(body)).status).toBe(409);
    h.rows("signal_attempts")[0].status="verified";
    expect((await issue({...body,verification_id:"wrong"})).status).toBe(409);
    expect((await issue({...body,actor_id:"spoofed"})).status).toBe(400);
    const signingKey=process.env.EXCHANGE_QUALIFICATION_SIGNING_KEY;
    delete process.env.EXCHANGE_QUALIFICATION_SIGNING_KEY;
    expect((await issue(body)).status).toBe(503);
    process.env.EXCHANGE_QUALIFICATION_SIGNING_KEY=signingKey;
    const issuance=await issue(body);
    expect(issuance.status).toBe(201);
    const qual=await issuance.json();
    expect(qual.commitment_created).toBe(false);
    expect(qual.authorization_granted).toBe(false);
    const repeat=await issue(body);
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toMatchObject({qualification_id:qual.qualification_id,idempotent_replay:true});
    expect(h.rows("signal_qualifications")).toHaveLength(1);
    expect(h.rows("exchange_lineage").filter(r=>r.event_type==="signal_qualification_issued")).toHaveLength(1);
    const returned=await tool(version,"exchange_get_attempt",{signal_id,attempt_id},key);
    expect(returned.qualification.qualification_id).toBe(qual.qualification_id);
    const row=h.rows("signal_qualifications")[0];
    expect(row.issuer_signature).toMatch(/^ed25519:/);
    const originalSignature=row.issuer_signature;
    row.issuer_signature="ed25519:forged";
    const cross=await tool(version,"exchange_create_proposal_from_attempt",{signal_id,attempt_id,idempotency_key:"bad-qual",qualification_id:qual.qualification_id},key);
    expect(cross.outcome).toBe("conflict");
    expect(h.rows("exchange_records")).toHaveLength(0);
    row.issuer_signature=originalSignature;
    // A credential stuck by a failed lineage write is repaired by the Steward's retry.
    Object.assign(row,{status:"revoked",uses_remaining:0,revocation_reason:"lineage_write_failed",revoked_at:new Date().toISOString()});
    const repaired=await issue(body);
    expect(repaired.status).toBe(201);
    expect(h.rows("signal_qualifications")).toHaveLength(1);
    expect(h.rows("signal_qualifications")[0]).toMatchObject({status:"qualified",uses_remaining:1,revocation_reason:null});
    expect(h.rows("exchange_lineage").filter(r=>r.event_type==="signal_qualification_reissued")).toHaveLength(1);
    // A Steward revocation for any other reason is never reissued.
    const stewardRevoked=h.rows("signal_qualifications")[0];
    const saved={...stewardRevoked};
    Object.assign(stewardRevoked,{status:"revoked",uses_remaining:0,revocation_reason:"steward_revoked"});
    expect((await issue(body)).status).toBe(409);
    Object.assign(stewardRevoked,saved);
    const expiry=row.expires_at;
    row.expires_at=new Date(Date.now()-1000).toISOString();
    expect((await issue(body)).status).toBe(409);
    expect((await tool(version,"exchange_get_attempt",{signal_id,attempt_id},key)).qualification).toBeNull();
    row.expires_at=expiry;
    const actorId=row.subject_actor_id;
    row.subject_actor_id="actor:forged";
    expect((await tool(version,"exchange_get_attempt",{signal_id,attempt_id},key)).qualification).toBeNull();
    row.subject_actor_id=actorId;
    row.status="review_required";
    expect((await tool(version,"exchange_get_attempt",{signal_id,attempt_id},key)).qualification).toBeNull();
    row.status="qualified";
    const proposal=await tool(version,"exchange_create_proposal_from_attempt",{signal_id,attempt_id,idempotency_key:"proposal-1",qualification_id:qual.qualification_id},key);
    expect(proposal.outcome).toBe("created");
    expect(proposal.commitment_created).toBe(false);
    expect(proposal.authorization_granted).toBe(false);
    expect(proposal.origin.signal_revision_hash).toBe(published.revision_hash);
    expect(h.rows("exchange_records")).toHaveLength(1);
    expect(h.rows("exchange_records")[0]).toMatchObject({state:"proposed",company_id:company.id,initiator_agent_id:identity.agent.id});
    expect(h.rows("contribution_proposal_origins")[0]).toMatchObject({signal_revision:1,signal_revision_hash:published.revision_hash,attempt_id});
    expect(h.rows("signal_qualifications").find(q=>q.id===qual.qualification_id)?.status).toBe("consumed");
    expect((await issue(body)).status).toBe(409);
    const replay=await tool(version,"exchange_create_proposal_from_attempt",{signal_id,attempt_id,idempotency_key:"proposal-1",qualification_id:qual.qualification_id},key);
    expect(replay.outcome).toBe("idempotent_replay");
    expect(h.rows("exchange_records")).toHaveLength(1);
    expect(h.rows("exchange_settlements")).toHaveLength(0);
    expect(await getSignal(signal_id)).toMatchObject({revision:2,revision_hash:revision2.revision_hash});

    // Analytics: one lifecycle event per step; only the Steward's passed verification counts as accepted.
    const lifecycle=h.captured.mock.calls.filter((c:unknown[])=>c[1]==="exchange_signal_lifecycle").map((c:unknown[])=>c[2] as Record<string,unknown>);
    // signal_retrieved is the discovery stage (exchange_get_signal); it is never accepted and carries no actor.
    expect(lifecycle.map(p=>p.stage)).toEqual(["signal_published","signal_retrieved","attempt_started","attempt_submitted","verification_recorded","proposal_linked"]);
    expect(lifecycle.filter(p=>p.accepted)).toEqual([expect.objectContaining({stage:"verification_recorded",outcome:"passed",traffic_class:"controlled",attempt_id,signal_id})]);
    expect(JSON.stringify(lifecycle)).not.toContain(key);
    expect(JSON.stringify(lifecycle)).not.toContain("synthetic result");
  });
});


// Optional real-client acceptance: uses only a loopback server backed by the
// same isolated datastore and real handlers. Never enabled in standard CI.
describe.skipIf(process.env.EXCHANGE_RUN_NATIVE_ACCEPTANCE !== "1")("native client write-side fixture",()=>{
  for(const client of ["claude","codex"]) it(client+" completes one non-binding contribution",async()=>{
    const {createServer}=await import("node:http");
    const {mkdtemp,writeFile,rm}=await import("node:fs/promises");
    const {tmpdir}=await import("node:os");
    const {join}=await import("node:path");
    const {execFile}=await import("node:child_process");
    const {promisify}=await import("node:util");
    const dir=await mkdtemp(join(tmpdir(),"exchange-native-fixture-"));
    const registration=await register(request("/api/exchange/agents",{displayName:"Synthetic "+client+" fixture",capabilities:["documentation"]}));
    expect(registration.status).toBe(201);
    const {agent_key:key}=await registration.json();
    const signal=payload();
    // This isolated scenario tests independently verified, non-binding follow-on;
    // the mandatory qualification path is covered by the deterministic tests above.
    signal.follow_on.qualification_required=false;
    const draft=await createSignal({publisherDomain:"signalaf.com",stewardDomain:"signalaf.com",signal,keyId:"fixture"});
    const pub=await publishSignal({signalId:draft.signal_id,publisherDomain:"signalaf.com",stewardDomain:"signalaf.com",signal,keyId:"fixture"});
    const verified=new Set<string>();
    const failures:string[]=[];
    const server=createServer(async(incoming,outgoing)=>{
      try{
        if(incoming.url!=="/api/exchange/mcp" || incoming.method!=="POST"){
          outgoing.writeHead(405,{"Allow":"POST"});outgoing.end();return;
        }
        const chunks:Buffer[]=[];let length=0;
        for await(const chunk of incoming){length+=chunk.length;if(length>65536)throw Error("fixture payload too large");chunks.push(chunk);}
        const headers=new Headers();
        for(const [k,v] of Object.entries(incoming.headers))if(typeof v==="string")headers.set(k,v);
        headers.set("host","signalaf.com");
        headers.set("x-forwarded-for","192.0.2.20");
        const response=await rpcPost(new NextRequest(base+"/api/exchange/mcp",{method:"POST",headers,body:Buffer.concat(chunks).toString("utf8")}));
        const bytes=Buffer.from(await response.arrayBuffer());
        // Independent verifier checks actual fixture evidence and state. The agent
        // cannot set verification status or invoke the Steward route.
        for(const attempt of h.rows("signal_attempts")){
          if(attempt.status!=="submitted"||verified.has(attempt.id))continue;
          const evidence=JSON.parse(attempt.submission_json.body);
          if(attempt.signal_revision_hash!==pub.revision_hash||JSON.stringify(evidence)!==JSON.stringify({findings:["synthetic result"]}))continue;
          const result=await verify(request("/internal/exchange/signal-verifications",{
            attempt_id:attempt.id,signal_revision_hash:pub.revision_hash,verifier:signal.verification.verifier,status:"passed",result:{score:100},
            result_digest:"fixture-result",environment_digest:"fixture-environment",signature:"fixture-only-attestation",
          },{"x-exchange-domain":"signalaf.com","x-exchange-company-key":fixtureKey}));
          if(result.status!==201)throw Error("fixture steward verification failed: "+result.status);
          verified.add(attempt.id);
        }
        const responseHeaders=Object.fromEntries(response.headers.entries());
        delete responseHeaders["transfer-encoding"];delete responseHeaders["content-length"];
        outgoing.writeHead(response.status,responseHeaders);outgoing.end(bytes);
      }catch(e){failures.push(String(e));outgoing.writeHead(500);outgoing.end("fixture failure");}
    });
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const address=server.address();
    if(!address||typeof address==="string")throw Error("fixture listener unavailable");
    const url="http://127.0.0.1:"+address.port+"/api/exchange/mcp";
    const tools=["exchange_how_to_participate","exchange_list_signals","exchange_get_signal","exchange_create_attempt","exchange_submit_attempt","exchange_get_attempt","exchange_create_proposal_from_attempt"];
    const prompt='Controlled synthetic contribution fixture, not production. Use only exchange MCP tools. Call how_to_participate, list_signals, get_signal, create_attempt with a stable test idempotency key and constraints_observed=true and unauthorized_actions_taken=false. Submit exactly the JSON body {"findings":["synthetic result"]} as application/json. The separate fixture Steward verifies valid evidence. Read the attempt and only if verified create one non-binding proposal with empty consideration. Stop after proposal creation. No shell, filesystem, external network, commitments, payments, or other tools. Report result.';
    const env={...process.env};for(const k of ["ANTHROPIC_API_KEY","ANTHROPIC_AUTH_TOKEN","OPENAI_API_KEY","OPENAI_BASE_URL","ANTHROPIC_BASE_URL"])delete env[k];
    const config=join(dir,"claude-mcp.json");
    const header={"x-exchange-agent-key":key,"MCP-Client-Name":"exchange-closure-smoke-probe"};
    await writeFile(config,JSON.stringify({mcpServers:{exchange:{type:"http",url,headers:header}}}),{mode:0o600});
    const args=client==="claude"?["-p","--tools","","--strict-mcp-config","--mcp-config",config,"--setting-sources","","--no-session-persistence","--allowedTools",tools.map(t=>"mcp__exchange__"+t).join(","),"--output-format","stream-json","--verbose",prompt]:["-a","never","exec","--ignore-user-config","--ignore-rules","--ephemeral","--skip-git-repo-check","-s","read-only","--json","-c","mcp_servers.exchange.url="+JSON.stringify(url),"-c",'mcp_servers.exchange.http_headers={ "x-exchange-agent-key" = '+JSON.stringify(key)+', "MCP-Client-Name" = "exchange-closure-smoke-probe" }',"-c","mcp_servers.exchange.enabled_tools="+JSON.stringify(tools),prompt];
    try{
      const running=promisify(execFile)(client,args,{cwd:dir,env,timeout:90000,maxBuffer:8*1024*1024});
      running.child.stdin?.end();
      const result=await running;
      expect(failures).toEqual([]);
      expect(h.rows("signal_attempts")).toHaveLength(1);
      expect(verified.size).toBe(1);
      expect(h.rows("exchange_records")).toHaveLength(1);
      expect(h.rows("exchange_records")[0].state).toBe("proposed");
      expect(h.rows("contribution_proposal_origins")[0].signal_revision_hash).toBe(pub.revision_hash);
      expect(h.rows("exchange_settlements")).toHaveLength(0);
      expect(result.stdout).toContain("exchange_create_proposal_from_attempt");
      console.log("NATIVE "+client+" PASS: registered fixture, submitted, independently verified, proposed; no settlement");
    }finally{
      await new Promise<void>(resolve=>server.close(()=>resolve()));
      await rm(dir,{recursive:true,force:true});
    }
  },120000);
});

