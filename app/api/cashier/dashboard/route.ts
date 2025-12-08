import { NextRequest, NextResponse } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const cashierId = searchParams.get('cashierId')

    if (!cashierId) {
      return NextResponse.json({
        success: false,
        error: 'cashierId is required'
      }, { status: 400 })
    }

    let reservedLotsForQueue: any[] = []

    try {
      const { data: reservedLots, error: reservedError } = await supabaseServer
        .from('lots')
        .select('id, owner_id, status, balance, price, lot_number, section_id, date_reserved, deleted_at, clients:owner_id(name, email)')
        .eq('status', 'Reserved')
        .is('deleted_at', null)

      if (!reservedError && reservedLots && reservedLots.length > 0) {
        reservedLotsForQueue = reservedLots as any[]

        for (const lot of reservedLots as any[]) {
          if (!lot.owner_id) continue

          const { data: existingPending, error: pendingLookupError } = await supabaseServer
            .from('payments')
            .select('id')
            .eq('client_id', lot.owner_id)
            .eq('lot_id', lot.id)
            .in('payment_status', ['Pending', 'Overdue'])
            .is('deleted_at', null)
            .limit(1)

          if (pendingLookupError) {
            console.error('[Cashier Dashboard API] Pending lookup error:', pendingLookupError)
            continue
          }

          if (existingPending && Array.isArray(existingPending) && existingPending.length > 0) {
            continue
          }

          const lotBalance = typeof lot.balance === 'number' && lot.balance > 0 ? lot.balance : Number(lot.price) || 0
          const ownerIdStr = String(lot.owner_id)
          const referenceNumber = `AUTO-${Date.now().toString(36).toUpperCase()}-${ownerIdStr.slice(0, 6).toUpperCase()}`
          const reservationDate = new Date().toISOString().split('T')[0]

          const { error: insertError } = await supabaseServer
            .from('payments')
            .insert({
              client_id: lot.owner_id,
              lot_id: lot.id,
              amount: lotBalance,
              payment_type: 'Installment',
              payment_method: 'Cash',
              payment_status: 'Pending',
              due_date: reservationDate,
              reference_number: referenceNumber,
              notes: 'Auto-generated pending payment awaiting cashier confirmation (cashier dashboard sync).'
            })

          if (insertError) {
            console.error('[Cashier Dashboard API] Failed to auto-insert pending payment:', {
              insertError,
              lot_id: lot.id,
              owner_id: lot.owner_id,
              referenceNumber,
            })
          }
        }
      } else if (reservedError) {
        console.error('[Cashier Dashboard API] Reserved lots fetch error:', reservedError)
      }
    } catch (syncError) {
      console.error('[Cashier Dashboard API] Error ensuring pending payments:', syncError)
    }

    const today = new Date()
    const todayDate = today.toISOString().split('T')[0]
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1).toISOString()

    const [processedRes, queueRes, notificationsRes] = await Promise.all([
      supabaseServer
        .from('payments')
        .select(`
          id,
          amount,
          payment_status,
          payment_type,
          payment_method,
          payment_date,
          due_date,
          created_at,
          client_id,
          lot_id,
          reference_number,
          notes,
          clients(name, email),
          lots(lot_number, section_id)
        `)
        .eq('processed_by', cashierId)
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(100),
      supabaseServer
        .from('payments')
        .select(`
          id,
          amount,
          payment_status,
          payment_type,
          payment_method,
          payment_date,
          due_date,
          created_at,
          client_id,
          lot_id,
          processed_by,
          reference_number,
          clients(name, email),
          lots(lot_number, section_id, balance, price)
        `)
        .in('payment_status', ['Pending', 'Overdue'])
        .is('deleted_at', null)
        .order('payment_date', { ascending: true })
        .limit(50),
      supabaseServer
        .from('notifications')
        .select('id, title, message, created_at, is_read, notification_type, related_payment_id')
        .eq('recipient_type', 'cashier')
        .eq('recipient_id', cashierId)
        .order('created_at', { ascending: false })
        .limit(30)
    ])

    if (processedRes.error) throw processedRes.error
    if (queueRes.error) throw queueRes.error
    if (notificationsRes.error) throw notificationsRes.error

    const processedPayments = processedRes.data || []
    const rawQueue = queueRes.data || []
    const notifications = notificationsRes.data || []

    // Deduplicate base queue so we only show at most one pending/overdue
    // entry per (client_id, lot_id) pair. This prevents the Payment
    // Management list from multiplying the same client+lot combination
    // when multiple identical pending rows exist in the payments table.
    const baseQueueMap = new Map<string, any>()
    const baseQueue: any[] = []

    for (const payment of rawQueue as any[]) {
      const clientKey = payment.client_id ? String(payment.client_id) : ''
      const lotKey = payment.lot_id ? String(payment.lot_id) : ''

      // If both client_id and lot_id are present, use them as the
      // deduplication key. Otherwise, fall back to the unique payment id
      // so walk-in / unassigned entries are not accidentally merged.
      const key = clientKey && lotKey ? `${clientKey}::${lotKey}` : `id::${payment.id}`

      if (!baseQueueMap.has(key)) {
        baseQueueMap.set(key, payment)
        baseQueue.push(payment)
      }
    }

    let queue = baseQueue

    try {
      if (reservedLotsForQueue && reservedLotsForQueue.length > 0) {
        const existingPairs = new Set<string>()

        for (const payment of baseQueue as any[]) {
          const key = `${payment.client_id || ''}::${payment.lot_id || ''}`
          existingPairs.add(key)
        }

        const syntheticEntries: any[] = []

        for (const lot of reservedLotsForQueue as any[]) {
          if (!lot.owner_id) continue

          const pairKey = `${lot.owner_id}::${lot.id}`
          if (existingPairs.has(pairKey)) continue

          const lotBalance = typeof lot.balance === 'number' && lot.balance > 0
            ? lot.balance
            : Number(lot.price) || 0

          const reservationDate = typeof lot.date_reserved === 'string' && lot.date_reserved
            ? lot.date_reserved
            : todayDate

          syntheticEntries.push({
            id: `synthetic-${lot.id}-${lot.owner_id}`,
            amount: lotBalance,
            payment_status: 'Pending',
            payment_type: 'Installment',
            payment_method: 'Cash',
            payment_date: null,
            due_date: reservationDate,
            created_at: reservationDate,
            client_id: lot.owner_id,
            lot_id: lot.id,
            processed_by: null,
            reference_number: null,
            clients: lot.clients || null,
            lots: {
              lot_number: lot.lot_number || lot.id,
              section_id: lot.section_id || null,
              balance: typeof lot.balance === 'number' ? lot.balance : null,
              price: typeof lot.price === 'number' ? lot.price : Number(lot.price) || null,
            },
          })
        }

        if (syntheticEntries.length > 0) {
          queue = [...baseQueue, ...syntheticEntries]
        }
      }
    } catch (queueAugmentError) {
      console.error('[Cashier Dashboard API] Error building synthetic queue entries:', queueAugmentError)
      queue = baseQueue
    }

    // Ensure inactive clients without visible pending payments still appear in the queue
    try {
      const { data: inactiveClients, error: inactiveError } = await supabaseServer
        .from('clients')
        .select('id, name, email, status, created_at, deleted_at, contract_lot_number')
        .eq('status', 'inactive')
        .is('deleted_at', null)

      if (inactiveError) {
        console.error('[Cashier Dashboard API] Inactive clients fetch error:', inactiveError)
      } else if (inactiveClients && inactiveClients.length > 0) {
        const queueClientIds = new Set<string>()
        ;(queue as any[]).forEach((payment: any) => {
          if (payment.client_id) {
            queueClientIds.add(String(payment.client_id))
          }
        })

        const reservedByClient = new Map<string, any>()
        reservedLotsForQueue.forEach((lot: any) => {
          if (lot.owner_id) {
            const key = String(lot.owner_id)
            if (!reservedByClient.has(key)) {
              reservedByClient.set(key, lot)
            }
          }
        })

        const syntheticClientEntries: any[] = []

        for (const client of inactiveClients as any[]) {
          const clientId = String(client.id)
          if (!clientId || queueClientIds.has(clientId)) continue

          let lot: any = reservedByClient.get(clientId) || null

          // Fallback: look up lot by the clients contract_lot_number if no reserved lot is linked yet
          if (!lot && client.contract_lot_number) {
            try {
              const { data: candidateLot, error: candidateError } = await supabaseServer
                .from('lots')
                .select('id, lot_number, section_id, balance, price, date_reserved')
                .eq('lot_number', client.contract_lot_number)
                .is('deleted_at', null)
                .maybeSingle()

              if (candidateError) {
                console.error('[Cashier Dashboard API] Fallback lot lookup for client failed:', {
                  error: candidateError,
                  client_id: clientId,
                  lot_number: client.contract_lot_number,
                })
              }

              if (candidateLot) {
                lot = candidateLot
              }
            } catch (fallbackError) {
              console.error('[Cashier Dashboard API] Unexpected error during fallback lot lookup:', fallbackError)
            }
          }

          const lotBalance = lot
            ? (typeof lot.balance === 'number' && lot.balance > 0 ? lot.balance : Number(lot.price) || 0)
            : 0

          const reservationDate = lot && typeof lot.date_reserved === 'string' && lot.date_reserved
            ? lot.date_reserved
            : todayDate

          // As a safety net, ensure there is a real Pending payment row for this
          // inactive client + reserved lot combination. This backs the synthetic
          // queue entry with an actual payment record so future dashboard loads
          // can rely purely on the payments table.
          if (lot && lotBalance > 0) {
            try {
              const { data: existingPending } = await supabaseServer
                .from('payments')
                .select('id')
                .eq('client_id', clientId)
                .eq('lot_id', lot.id)
                .in('payment_status', ['Pending', 'Overdue'])
                .is('deleted_at', null)
                .limit(1)

              if (!existingPending || existingPending.length === 0) {
                const referenceNumber = `AUTOQ-${Date.now().toString(36).toUpperCase()}-${clientId.slice(0, 6).toUpperCase()}`

                const { error: syncInsertError } = await supabaseServer
                  .from('payments')
                  .insert({
                    client_id: clientId,
                    lot_id: lot.id,
                    amount: lotBalance,
                    payment_type: 'Installment',
                    payment_method: 'Cash',
                    payment_status: 'Pending',
                    due_date: reservationDate,
                    reference_number: referenceNumber,
                    notes: 'Auto-generated pending payment for inactive client with reserved lot (cashier dashboard sync).',
                  })

                if (syncInsertError) {
                  console.error('[Cashier Dashboard API] Failed to persist synthetic pending payment:', {
                    error: syncInsertError,
                    client_id: clientId,
                    lot_id: lot.id,
                    reference_number: referenceNumber,
                  })
                }
              }
            } catch (syncPersistError) {
              console.error('[Cashier Dashboard API] Unexpected error while ensuring pending payment for inactive client:', {
                error: syncPersistError,
                client_id: clientId,
                lot_id: lot?.id,
              })
            }
          }

          syntheticClientEntries.push({
            id: `client-pending-${clientId}`,
            amount: lotBalance,
            payment_status: 'Pending',
            payment_type: 'Installment',
            payment_method: 'Cash',
            payment_date: null,
            due_date: reservationDate,
            created_at: client.created_at || reservationDate,
            client_id: clientId,
            lot_id: lot ? lot.id : null,
            processed_by: null,
            reference_number: null,
            clients: {
              name: client.name,
              email: client.email,
            },
            lots: lot
              ? {
                  lot_number: lot.lot_number || lot.id,
                  section_id: lot.section_id || null,
                  balance: typeof lot.balance === 'number' ? lot.balance : null,
                  price: typeof lot.price === 'number' ? lot.price : Number(lot.price) || null,
                }
              : {
                  lot_number: client.contract_lot_number || null,
                  section_id: null,
                  balance: null,
                  price: null,
                },
          })
        }

        if (syntheticClientEntries.length > 0) {
          queue = [...queue, ...syntheticClientEntries]
        }
      }
    } catch (inactiveSyncError) {
      console.error('[Cashier Dashboard API] Error building inactive client queue entries:', inactiveSyncError)
    }

    queue = (queue as any[]).map((item) => {
      let normalizedAmount = 0

      if (typeof item.amount === 'number') {
        normalizedAmount = item.amount
      } else if (item.amount != null) {
        const parsed = Number(item.amount)
        normalizedAmount = Number.isFinite(parsed) ? parsed : 0
      }

      if (!normalizedAmount && item.lots) {
        const lotBalance =
          typeof item.lots.balance === 'number' && item.lots.balance > 0
            ? item.lots.balance
            : Number((item.lots as any).price) || 0

        if (lotBalance > 0) {
          normalizedAmount = lotBalance
        }
      }

      return {
        ...item,
        amount: normalizedAmount,
      }
    })

    try {
      const { data: allPending, error: allPendingError } = await supabaseServer
        .from('payments')
        .select(`
          id,
          amount,
          payment_status,
          payment_type,
          payment_method,
          payment_date,
          due_date,
          created_at,
          client_id,
          lot_id,
          processed_by,
          reference_number,
          clients(name, email),
          lots(lot_number, section_id, balance, price)
        `)
        .in('payment_status', ['Pending', 'Overdue'])
        .is('deleted_at', null)

      if (!allPendingError && allPending) {
        const byId = new Map<string, any>()
        ;(queue as any[]).forEach((item: any) => {
          const idKey = item && item.id ? String(item.id) : ''
          if (idKey && !byId.has(idKey)) {
            byId.set(idKey, item)
          }
        })

        for (const payment of allPending as any[]) {
          const idKey = payment && payment.id ? String(payment.id) : ''
          if (!idKey || byId.has(idKey)) continue
          byId.set(idKey, payment)
        }

        queue = Array.from(byId.values())
      } else if (allPendingError) {
        console.error('[Cashier Dashboard API] Fallback pending payments fetch error:', allPendingError)
      }
    } catch (allPendingUnexpected) {
      console.error('[Cashier Dashboard API] Unexpected error while ensuring all pending payments in queue:', allPendingUnexpected)
    }

    const todayPayments = processedPayments.filter((payment) => {
      if (!payment.payment_date) return false
      return new Date(payment.payment_date).toISOString().split('T')[0] === todayDate
    })

    const todaysAmount = todayPayments.reduce((sum, payment) => sum + (payment.amount || 0), 0)
    const monthCompleted = processedPayments.filter((payment) => {
      if (!payment.created_at) return false
      return new Date(payment.created_at).toISOString() >= monthStart && payment.payment_status === 'Completed'
    }).length

    const summary = {
      todaysWalkIns: todayPayments.length,
      todaysAmount,
      queueSize: queue.length,
      completedThisMonth: monthCompleted,
      pendingAssigned: processedPayments.filter((payment) => payment.payment_status === 'Pending').length,
    }

    return NextResponse.json({
      success: true,
      data: {
        summary,
        processedPayments,
        queue,
        notifications
      }
    })
  } catch (error: any) {
    console.error('[Cashier Dashboard API] Error:', error)
    return NextResponse.json({
      success: false,
      error: error?.message || 'Failed to load cashier dashboard'
    }, { status: 500 })
  }
}
