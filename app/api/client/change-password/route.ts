import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { supabaseServer } from '@/lib/supabase-server'

export async function POST(request: NextRequest) {
  try {
    const { clientId, currentPassword, newPassword } = await request.json()

    if (!clientId || !currentPassword || !newPassword) {
      return NextResponse.json(
        { success: false, error: 'clientId, currentPassword, and newPassword are required' },
        { status: 400 }
      )
    }

    if (typeof newPassword !== 'string' || newPassword.length < 6) {
      return NextResponse.json(
        { success: false, error: 'New password must be at least 6 characters long.' },
        { status: 400 }
      )
    }

    const { data: client, error } = await supabaseServer
      .from('clients')
      .select('id, password_hash, status')
      .eq('id', clientId)
      .is('deleted_at', null)
      .maybeSingle()

    if (error || !client) {
      return NextResponse.json(
        { success: false, error: 'Client account not found.' },
        { status: 404 }
      )
    }

    if (client.status !== 'active') {
      return NextResponse.json(
        { success: false, error: 'Your account is not active. Please contact cemetery administration.' },
        { status: 403 }
      )
    }

    const match = await bcrypt.compare(currentPassword, client.password_hash)
    if (!match) {
      return NextResponse.json(
        { success: false, error: 'Current password is incorrect.' },
        { status: 401 }
      )
    }

    const newHash = await bcrypt.hash(newPassword, 10)

    const { error: updateError } = await supabaseServer
      .from('clients')
      .update({
        password_hash: newHash,
        must_change_password: false,
        updated_at: new Date().toISOString(),
      })
      .eq('id', clientId)

    if (updateError) {
      console.error('[Client Change Password API] Update failed:', updateError)
      return NextResponse.json(
        { success: false, error: 'Failed to update password. Please try again.' },
        { status: 500 }
      )
    }

    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error('[Client Change Password API] Unexpected error:', error)
    return NextResponse.json(
      { success: false, error: error?.message || 'Internal server error' },
      { status: 500 }
    )
  }
}
