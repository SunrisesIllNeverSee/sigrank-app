import { NextRequest, NextResponse } from 'next/server'
import { AgentRegistrationSchema } from '@/lib/exchange-gateway/src/schema'
import { getExchangeAdmin, hashSecret, newReferralCode, newSecret, requestIdentity } from '@/lib/exchange/server'
import { rateLimitAllowAsync } from '@/lib/exchange/rate-limit'
import { captureServer } from '@/lib/infra/posthog/server'

// Aggregate registration outcomes only. Never export identity, contact data,
// credentials, request payload, or an unverified actor ID to analytics.
async function registrationOutcome(result: 'created' | 'rate_limited' | 'invalid' | 'conflict' | 'server_error') {
  await captureServer('exchange-system', 'exchange_agent_registration', {
    result, $process_person_profile: false,
  })
}

export async function POST(req: NextRequest) {
  if (!(await rateLimitAllowAsync(requestIdentity(req), 'exchange_agent_signup'))) {
    await registrationOutcome('rate_limited')
    return NextResponse.json({ error: 'Rate limited' }, { status: 429 })
  }
  const parsed = AgentRegistrationSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success || parsed.data.honeypot) {
    await registrationOutcome('invalid')
    return NextResponse.json({ error: 'Invalid agent registration', ...(!parsed.success ? { details: parsed.error.flatten() } : {}) }, { status: 400 })
  }
  const agentKey = newSecret('agent')
  const referralCode = newReferralCode()
  const admin = getExchangeAdmin()
  const p = parsed.data
  const { data, error } = await admin.from('exchange_agents').insert({
    display_name: p.displayName, did: p.did || null, email: p.email || null,
    capabilities: p.capabilities, agent_key_hash: hashSecret(agentKey),
    referral_code: referralCode, referred_by_code: p.referredByCode || null,
    payout_provider: p.payoutProvider || null, payout_account_id: p.payoutAccountId || null,
  }).select('id,display_name,did,referral_code,capabilities').single()
  if (error) {
    const conflict = error.code === '23505'
    await registrationOutcome(conflict ? 'conflict' : 'server_error')
    return NextResponse.json({ error: conflict ? 'Agent identity already registered' : 'Registration failed' }, { status: conflict ? 409 : 500 })
  }
  await registrationOutcome('created')
  return NextResponse.json({ agent: data, agent_key: agentKey, warning: 'Save this key now; only its hash is stored.' }, {
    status: 201, headers: { 'Cache-Control': 'no-store' },
  })
}
