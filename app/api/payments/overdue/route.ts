import { NextRequest, NextResponse } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'

export const dynamic = 'force-dynamic'

function toDateOnlyString(date: Date) {
  return date.toISOString().split('T')[0]
}

function computeDaysLate(dueDate?: string | null): number {
  if (!dueDate) return 0
  const parsed = new Date(dueDate)
  if (Number.isNaN(parsed.getTime())) return 0
  const now = new Date()
  const diffMs = now.getTime() - parsed.getTime()
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
  return diffDays > 0 ? diffDays : 0
}

export async function POST(request: NextRequest) {
  try {
    const url = new URL(request.url)
    const searchParams = url.searchParams
    const body = await request.json().catch(() => ({} as any))

    const graceDaysRaw = body.graceDays ?? searchParams.get('graceDays') ?? 30
    const graceDays = Math.max(1, Number(graceDaysRaw) || 30)

    const limitRaw = body.limit ?? searchParams.get('limit') ?? 100
    const limit = Math.max(1, Math.min(500, Number(limitRaw) || 100))

    const clientIdFilter = body.clientId ?? searchParams.get('clientId') ?? null

    // Determine system employee to attribute the pending actions to
    const systemEmployeeIdEnv = process.env.APPROVAL_SYSTEM_EMPLOYEE_ID || null

    let systemEmployee: { id: string; username: string; name: string | null } | null = null

    if (systemEmployeeIdEnv) {
      const { data, error } = await supabaseServer
        .from('employees')
        .select('id, username, name, status')
        .eq('id', systemEmployeeIdEnv)
        .eq('status', 'active')
        .maybeSingle()

      if (!error && data) {
        systemEmployee = {
          id: data.id,
          username: data.username,
          name: data.name,
        }
      }
    }

    if (!systemEmployee) {
      const { data, error } = await supabaseServer
        .from('employees')
        .select('id, username, name, status')
        .eq('status', 'active')
        .order('created_at', { ascending: true })
        .limit(1)

      if (error || !data || data.length === 0) {
        console.error('[Overdue Payments] No active employee found to attribute approval requests:', error)
        return NextResponse.json({
          success: false,
          error: 'No active employee found to own overdue payment approval requests. Please ensure at least one active employee record exists.',
        }, { status: 500 })
      }

      systemEmployee = {
        id: data[0].id,
        username: data[0].username,
        name: data[0].name,
      }
    }

    const now = new Date()
    const threshold = new Date(now.getTime() - graceDays * 24 * 60 * 60 * 1000)
    const thresholdDate = toDateOnlyString(threshold)

    let paymentsQuery = supabaseServer
      .from('payments')
      .select('id, client_id, lot_id, amount, payment_status, payment_date, due_date, reference_number', { count: 'exact' })
      .eq('payment_status', 'Pending')
      .is('deleted_at', null)
      .lte('due_date', thresholdDate)
      .order('due_date', { ascending: true })
      .limit(limit)

    if (clientIdFilter) {
      paymentsQuery = paymentsQuery.eq('client_id', clientIdFilter)
    }

    const { data: candidates, error: paymentsError, count } = await paymentsQuery

    if (paymentsError) {
      console.error('[Overdue Payments] Failed to fetch candidate payments:', paymentsError)
      return NextResponse.json({
        success: false,
        error: 'Failed to load candidate payments for overdue review',
      }, { status: 500 })
    }

    if (!candidates || candidates.length === 0) {
      return NextResponse.json({
        success: true,
        checked: 0,
        created: 0,
        skippedExisting: 0,
        totalCandidates: count || 0,
        details: [],
      })
    }

    const paymentIds = candidates.map((p) => p.id)

    const { data: existingPending, error: existingError } = await supabaseServer
      .from('pending_actions')
      .select('target_id')
      .eq('action_type', 'payment_update')
      .eq('target_entity', 'payment')
      .eq('status', 'pending')
      .in('target_id', paymentIds)

    if (existingError) {
      console.error('[Overdue Payments] Failed to fetch existing pending actions:', existingError)
    }

    const existingTargetIds = new Set<string>((existingPending || []).map((row: any) => row.target_id))

    let created = 0
    let skippedExisting = 0
    const details: Array<{ paymentId: string; actionId?: string; skipped?: boolean; reason?: string }> = []

    for (const payment of candidates) {
      if (!payment.id) continue

      if (existingTargetIds.has(payment.id)) {
        skippedExisting += 1
        details.push({ paymentId: payment.id, skipped: true, reason: 'Pending payment_update already exists' })
        continue
      }

      const daysLate = computeDaysLate(payment.due_date)
      const monthsLate = daysLate > 0 ? Math.floor(daysLate / 30) : 0
      const priority = monthsLate >= 3 ? 'high' : 'normal'

      const notes = `Auto-generated overdue status change to Overdue for payment ${payment.reference_number || payment.id}. Due date ${payment.due_date || 'N/A'}, approximately ${daysLate} day(s) late.`

      const pendingActionData = {
        action_type: 'payment_update' as const,
        target_entity: 'payment' as const,
        target_id: payment.id as string,
        change_data: {
          status: 'Overdue',
        },
        previous_data: {
          status: payment.payment_status,
        },
        status: 'pending' as const,
        priority,
        category: 'financial' as const,
        notes,
        requested_by_id: systemEmployee!.id,
        requested_by_username: systemEmployee!.username,
        requested_by_name: systemEmployee!.name,
        related_client_id: payment.client_id || null,
        related_lot_id: payment.lot_id || null,
        related_payment_id: payment.id as string,
      }

      const { data: inserted, error: insertError } = await supabaseServer
        .from('pending_actions')
        .insert([pendingActionData])
        .select('id')
        .maybeSingle()

      if (insertError) {
        // Ignore unique constraint violations from the trigger/index
        const code = (insertError as any).code
        if (code === '23505') {
          skippedExisting += 1
          details.push({ paymentId: payment.id, skipped: true, reason: 'Duplicate pending action prevented by constraint' })
          continue
        }

        console.error('[Overdue Payments] Failed to create pending action for payment', payment.id, insertError)
        details.push({ paymentId: payment.id, skipped: true, reason: insertError.message || 'Insert failed' })
        continue
      }

      created += 1
      details.push({ paymentId: payment.id, actionId: inserted?.id })
    }

    return NextResponse.json({
      success: true,
      checked: candidates.length,
      totalCandidates: count || candidates.length,
      created,
      skippedExisting,
      details,
      meta: {
        graceDays,
        thresholdDate,
        systemEmployeeId: systemEmployee?.id,
      },
    })
  } catch (error: any) {
    console.error('[Overdue Payments] Unexpected error:', error)
    return NextResponse.json({
      success: false,
      error: error?.message || 'Unexpected server error while preparing overdue approvals',
    }, { status: 500 })
  }
}
