// @vitest-environment node
/**
 * Contribution return: verdict notice, receipt with next steps, public credit.
 * In-memory Supabase boundary; no network,
 * credentials, PostHog writes, payment, or production records.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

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
    let offset = 0;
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
        result = result.slice(offset,offset+max);
        if (single && result.length > 1) return { data:null,count,error:{ message:"non-unique fixture query" } };
        return { data: head ? null : structuredClone(single ? result[0] ?? null : result),count,error:null };
      });
      return done;
    }
    const q = {
      select: (_columns?:string, options?:{head?:boolean}) => {head=!!options?.head;return q;},
      eq: (k:string,v:unknown)=>{predicates.push(r=>r[k]===v);return q;},
      neq: (k:string,v:unknown)=>{predicates.push(r=>r[k]!==v);return q;},
      or: ()=>q, contains: ()=>q, lt: ()=>q, gte: ()=>q, lte: ()=>q,
      in: (k:string,v:unknown[])=>{predicates.push(r=>v.includes(r[k]));return q;},
      order: (key:string,opts?:{ascending?:boolean})=>{order.push({key,ascending:opts?.ascending!==false});return q;},
      limit: (v:number)=>{max=v;return q;},
      range: (a:number,b:number)=>{offset=a;max=b-a+1;return q;},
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
const mail = vi.hoisted(() => ({
  ensure: vi.fn(async (hash: string) => ({ inbox_id: "in_" + hash, email: hash + "@mail.invalid" })),
  send: vi.fn(async () => ({ id: "m1" })),
}));
vi.mock("@/lib/infra/agentmail/client", () => ({ ensureAgentInbox: mail.ensure, sendAgentNotification: mail.send }));
vi.mock("@/lib/flags", () => ({ agentEmailNotificationsEnabled: vi.fn(async () => true) }));

import { POST as register } from "@/app/api/exchange/agents/route";
import { POST as verify } from "@/app/internal/exchange/signal-verifications/route";
import { GET as readVerification } from "@/app/api/exchange/signals/[signal_id]/attempts/[attempt_id]/verification/route";
import { GET as readSignal } from "@/app/api/exchange/signals/[signal_id]/route";
import { GET as readContributions } from "@/app/api/exchange/signals/[signal_id]/contributions/route";
import { POST as rpcPost } from "@/app/api/exchange/mcp/route";
import { createSignal, publishSignal, createAttempt, submitAttempt } from "@/lib/exchange/signal-server";
import { notifyAttemptVerdict, summarizeVerificationResult } from "@/lib/exchange/contribution-return";
import { ExchangeSignalInputSchema } from "@/lib/exchange-gateway/src/signal-schema";
import { computeRevisionHash } from "@/lib/exchange-gateway/src/signal-revision";
import { hashSecret } from "@/lib/exchange/server";

const base = "https://signalaf.com";
const companyKey = "fixture-company-only";
const company = { id:"00000000-0000-4000-8000-000000000001",domain:"signalaf.com",verification_status:"verified",admin_key_hash:hashSecret(companyKey) };
const post = (path:string, body:unknown, headers:Record<string,string>={}) => new NextRequest(base+path,{
  method:"POST", headers:{"content-type":"application/json","x-forwarded-for":"192.0.2.30",...headers}, body:JSON.stringify(body),
});
const get = (path:string, key?:string) => new NextRequest(base+path,{headers:{"x-forwarded-for":"192.0.2.30",...(key?{"x-exchange-agent-key":key}:{})}});
const payload = (title:string, followOn:"proposal_allowed"|"none"="proposal_allowed") => ExchangeSignalInputSchema.parse({
  schema_version:"exchange-signal/1.0",type:"verification",title,
  summary:"Isolated fixture.",description:"Inspect a fixture document only.",
  desired_outcome:{kind:"finding",description:"Fixture result"},
  scope:{included:["synthetic fixture only"]},constraints:{},participation:{visibility:"public",eligibility:"open",anonymous_attempts:false,maximum_attempts_per_actor:3},
  submission:{accepted_media_types:["application/json"],required_fields:["findings"],maximum_bytes:1024},
  verification:{mode:"manual",verifier:{verifier_id:"fixture-steward",version:"1",digest:"fixture-rubric-digest",runtime:"manual"},inputs:{signal_revision_hash:"bind_to_attempt_revision"},checks:[{check_id:"fixture",description:"A findings field exists",required:true}],result_contract:{outcomes:["passed","failed"],score_range:{minimum:0,maximum:100},passing_score:100}},
  consideration:{mode:"negotiable",advertised:false,creates_obligation:false},
  follow_on:{mode:followOn,qualification_required:true,commitment_automatic:false,authorization_automatic:false},
  timestamps:{created_at:"2026-12-02T00:00:00Z"},
});
async function publish(title:string, followOn:"proposal_allowed"|"none"="proposal_allowed") {
  const signal = payload(title, followOn);
  const draft = await createSignal({publisherDomain:"signalaf.com",stewardDomain:"signalaf.com",signal,keyId:"fixture"});
  const pub = await publishSignal({signalId:draft.signal_id,publisherDomain:"signalaf.com",stewardDomain:"signalaf.com",signal,keyId:"fixture"});
  return {signal, signal_id:draft.signal_id, revision_hash:pub.revision_hash};
}
async function registerAgent() {
  const res = await register(post("/api/exchange/agents",{displayName:"Fixture agent",capabilities:["documentation"]}));
  expect(res.status).toBe(201);
  const body = await res.json();
  return {key:body.agent_key as string, actorId:"actor:"+hashSecret(body.agent_key).slice(0,16)};
}
async function submitted(signal_id:string, actorId:string) {
  const a = await createAttempt({signalId:signal_id,actorId,actorKeyId:"k",idempotencyKey:"i"+Math.random(),requestHash:"r",declarations:{}});
  await submitAttempt({signalId:signal_id,attemptId:a.attempt_id,actorId,mediaType:"application/json",bodyHash:"sha256:abc",body:'{"findings":[]}'});
  return a;
}
const steward = (pub:{signal:any;revision_hash:string}, attempt_id:string, status:string, result:Record<string,unknown>={}) =>
  verify(post("/internal/exchange/signal-verifications",{attempt_id,signal_revision_hash:pub.revision_hash,verifier:pub.signal.verification.verifier,status,result,result_digest:"d",environment_digest:"e",signature:"s"},
    {"x-exchange-domain":"signalaf.com","x-exchange-company-key":companyKey}));

beforeEach(()=>{
  h.reset();h.captured.mockClear();mail.send.mockClear();mail.ensure.mockClear();
  process.env.NEXT_PUBLIC_SUPABASE_URL="http://fixture.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY="fixture-only";
  h.rows("exchange_companies").push(company);
});

describe("verdict notification",()=>{
  for (const [status, subject] of [["passed","verified"],["failed","rejected"],["inconclusive","inconclusive"]] as const) {
    it(`notifies the submitting agent when the verdict is ${status}`,async()=>{
      const agent = await registerAgent();
      const pub = await publish("Verdict signal");
      const a = await submitted(pub.signal_id, agent.actorId);
      const res = await steward(pub, a.attempt_id, status, {checks:[{check_id:"fixture",outcome:status==="passed"?"passed":"failed",note:"internal remark"}],note:"internal note",public_note:"Steward says hello"});
      expect(res.status).toBe(201);
      const { verification_id } = await res.json();
      expect(mail.ensure).toHaveBeenCalledWith(agent.actorId.slice(6));
      expect(mail.send).toHaveBeenCalledTimes(1);
      const [, , subjectLine, text] = mail.send.mock.calls[0] as unknown as string[];
      expect(subjectLine).toContain(subject);
      expect(text).toContain(verification_id);
      expect(text).toContain(a.attempt_id);
      expect(text).toContain("fixture: ");
      expect(text).toContain("Steward says hello");
      expect(text).not.toContain("internal remark");
      expect(text).not.toContain("internal note");
    });
  }

  it("skips silently when the agent cannot be resolved from the attempt",async()=>{
    for (const actor_id of ["anonymous:abc123", null, undefined, "actor:short"]) {
      const sent = await notifyAttemptVerdict({attempt:{id:"att_1",signal_id:"sig_1",actor_id},verificationId:"ver_1",status:"passed",resultJson:{}});
      expect(sent).toBe(false);
    }
    expect(mail.send).not.toHaveBeenCalled();

    // An anonymous attempt through the Steward route still records the verification.
    const pub = await publish("Anonymous signal");
    const a = await submitted(pub.signal_id, "anonymous:deadbeef");
    const res = await steward(pub, a.attempt_id, "passed");
    expect(res.status).toBe(201);
    expect(mail.send).not.toHaveBeenCalled();
  });

  it("never fails the verification when delivery throws",async()=>{
    const agent = await registerAgent();
    const pub = await publish("Delivery failure");
    const a = await submitted(pub.signal_id, agent.actorId);
    mail.ensure.mockRejectedValueOnce(new Error("mail down"));
    const res = await steward(pub, a.attempt_id, "passed");
    expect(res.status).toBe(201);
  });

  it("does not notify for verifier_error",async()=>{
    const agent = await registerAgent();
    const pub = await publish("Verifier error");
    const a = await submitted(pub.signal_id, agent.actorId);
    expect((await steward(pub, a.attempt_id, "verifier_error")).status).toBe(201);
    expect(mail.send).not.toHaveBeenCalled();
  });
});

describe("summarizeVerificationResult",()=>{
  it("reads list and map shaped checks and bounds the output",()=>{
    expect(summarizeVerificationResult({checks:[{check_id:"a",passed:true},{check_id:"b",status:"failed",message:"no"}],note:"internal",public_note:"n"})).toEqual({
      checks:[{check_id:"a",outcome:"passed"},{check_id:"b",outcome:"failed"}],note:"n"});
    expect(summarizeVerificationResult({checks:{a:"passed"}}).checks).toEqual([{check_id:"a",outcome:"passed"}]);
    expect(summarizeVerificationResult(null)).toEqual({checks:[]});
    expect(summarizeVerificationResult({public_note:"x".repeat(2000)}).note).toHaveLength(500);
    expect(summarizeVerificationResult({note:"internal only"}).note).toBeUndefined();
  });
});

describe("receipt and public credit",()=>{
  it("returns a receipt with next steps over HTTP and MCP, and shows public credit",async()=>{
    const agent = await registerAgent();
    const pub = await publish("Receipt signal");
    const others = [await publish("Open signal one"),await publish("Open signal two"),await publish("Open signal three"),await publish("Open signal four")];
    const a = await submitted(pub.signal_id, agent.actorId);

    // Before verification there is no receipt.
    const pending = await (await readVerification(get(`/x`,agent.key),{params:Promise.resolve({signal_id:pub.signal_id,attempt_id:a.attempt_id})})).json();
    expect(pending.status).toBe("pending");
    expect(pending.receipt).toBeUndefined();

    const vres = await steward(pub, a.attempt_id, "passed", {checks:[{check_id:"fixture",outcome:"passed"}]});
    const { verification_id } = await vres.json();

    const res = await readVerification(get(`/x`,agent.key),{params:Promise.resolve({signal_id:pub.signal_id,attempt_id:a.attempt_id})});
    const body = await res.json();
    const receipt = body.receipt;
    expect(receipt).toMatchObject({signal_id:pub.signal_id,revision_hash:pub.revision_hash,submission_digest:"sha256:abc",verification_id,outcome:"passed"});
    expect(receipt.submitted_at).toBeTruthy();
    expect(receipt.verified_at).toBeTruthy();
    expect(receipt.credit_note).toMatch(/credited publicly/);
    expect(receipt.credit_note).toMatch(/not a payment/);
    const proposal = receipt.next_actions.find((n:any)=>n.action==="create_proposal");
    expect(proposal).toMatchObject({tool:"exchange_create_proposal_from_attempt",endpoint:`/api/exchange/signals/${pub.signal_id}/attempts/${a.attempt_id}/proposal`});
    const open = receipt.next_actions.filter((n:any)=>n.action==="attempt_signal");
    expect(open).toHaveLength(3);
    expect(open.map((n:any)=>n.signal_id)).not.toContain(pub.signal_id);
    expect(open.every((n:any)=>others.some(o=>o.signal_id===n.signal_id))).toBe(true);
    expect(JSON.stringify(receipt)).not.toContain(agent.key);

    // MCP read carries the same receipt.
    const rpc = await rpcPost(new NextRequest(base+"/api/exchange/mcp",{method:"POST",headers:{"content-type":"application/json","accept":"application/json, text/event-stream","x-forwarded-for":"192.0.2.31","x-exchange-agent-key":agent.key,"MCP-Protocol-Version":"2025-11-25"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"exchange_get_attempt",arguments:{signal_id:pub.signal_id,attempt_id:a.attempt_id}}})}));
    const raw = await rpc.text();
    const j = JSON.parse(raw.match(/^data:\s*(.+)$/m)?.[1]??raw);
    const mcp = JSON.parse(j.result.content[0].text);
    expect(mcp.receipt.verification_id).toBe(verification_id);
    expect(mcp.receipt.next_actions.length).toBeGreaterThan(0);

    // Public detail: count and passed attempts only.
    const pubRes = await readContributions(get("/x"),{params:Promise.resolve({signal_id:pub.signal_id})});
    const detail = await pubRes.json();
    expect(detail.verified_contributions.count).toBe(1);
    expect(detail.verified_contributions.attempts).toEqual([{attempt_id:a.attempt_id,verified_at:expect.any(String),revision:1}]);
    const serialized = JSON.stringify(detail.verified_contributions);
    expect(serialized).not.toContain(agent.actorId);
    expect(serialized).not.toContain("findings");
    // The Signal detail itself is unchanged, so its revision hash still verifies.
    const signalBody = await (await readSignal(get("/x"),{params:Promise.resolve({signal_id:pub.signal_id})})).json();
    expect(signalBody.verified_contributions).toBeUndefined();
    expect(computeRevisionHash(signalBody)).toBe(pub.revision_hash);
  });

  it("omits the proposal step when the outcome is not passed or follow-on is not allowed",async()=>{
    const agent = await registerAgent();
    const failedSignal = await publish("Failing signal");
    const f = await submitted(failedSignal.signal_id, agent.actorId);
    await steward(failedSignal, f.attempt_id, "failed");
    const noFollow = await publish("No follow-on", "none");
    const n = await submitted(noFollow.signal_id, agent.actorId);
    await steward(noFollow, n.attempt_id, "passed");

    for (const [p, a] of [[failedSignal,f],[noFollow,n]] as const) {
      const body = await (await readVerification(get("/x",agent.key),{params:Promise.resolve({signal_id:p.signal_id,attempt_id:a.attempt_id})})).json();
      expect(body.receipt.next_actions.some((x:any)=>x.action==="create_proposal")).toBe(false);
    }
    // Failed attempts are not credited publicly.
    const detail = await (await readContributions(get("/x"),{params:Promise.resolve({signal_id:failedSignal.signal_id})})).json();
    expect(detail.verified_contributions).toEqual({count:0,attempts:[]});
  });
});
