import { NextRequest, NextResponse } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'
import bcrypt from 'bcryptjs'

// Dev-only default credential hashes (admin123 / emp123)
// These are used to seed missing admin/employee rows in non-production environments
const DEV_ADMIN_HASH = '$2b$10$5j00crXy0vzsdKZvZCoDGOLNLQEJH0PqRSAXelwhnevC1Nq5JdfC.'
const DEV_EMPLOYEE_HASH = '$2b$10$wxirRKTKDQUS4my/F/ba9eQ1wP.2ZE0O8RkLmqwaUdh.rXD4/9FzK'

async function ensureDevDefaultUser(
  table: 'admins' | 'employees',
  userType: 'admin' | 'employee',
  username: string,
) {
  if (process.env.NODE_ENV === 'production') return null

  const expectedUsername = userType === 'admin' ? 'admin' : 'employee'
  if (username !== expectedUsername) return null

  try {
    const { data: existing, error: fetchError } = await supabaseServer
      .from(table)
      .select('*')
      .eq('username', expectedUsername)
      .is('deleted_at', null)
      .single()

    if (!fetchError && existing) {
      return existing
    }

    const password_hash = userType === 'admin' ? DEV_ADMIN_HASH : DEV_EMPLOYEE_HASH
    const name = userType === 'admin' ? 'Master Admin' : 'Default Employee'
    const email = userType === 'admin' ? 'admin@smpi.com' : 'employee@smpi.com'

    const { data: inserted, error: insertError } = await supabaseServer
      .from(table)
      .insert({
        username: expectedUsername,
        password_hash,
        name,
        email,
        status: 'active',
      })
      .select('*')
      .single()

    if (insertError) {
      console.error('[API] Failed to seed dev default user:', insertError)
      return null
    }

    return inserted
  } catch (err) {
    console.error('[API] ensureDevDefaultUser error:', err)
    return null
  }
}

// ============================================================================
// SERVER-SIDE LOGIN API
// ============================================================================
// This runs on the server where bcrypt works properly
// ============================================================================

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const { username, password, userType } = body

    console.log('[API] Login attempt:', { username, userType })

    // Validate input
    if (!username || !password || !userType) {
      return NextResponse.json(
        { success: false, error: 'Missing required fields' },
        { status: 400 }
      )
    }

    // Determine which table to query
    const table = userType === 'admin' ? 'admins' : 
                  userType === 'employee' ? 'employees' : 'clients'
    
    const usernameField = userType === 'client' ? 'email' : 'username'

    // Fetch user from database
    let { data: user, error } = await supabaseServer
      .from(table)
      .select('*')
      .eq(usernameField, username)
      .eq('status', 'active')
      .is('deleted_at', null)
      .single()

    // In dev, auto-seed default admin/employee accounts if missing
    if ((error || !user) && (userType === 'admin' || userType === 'employee')) {
      const seeded = await ensureDevDefaultUser(
        userType === 'admin' ? 'admins' : 'employees',
        userType,
        username,
      )
      if (seeded) {
        user = seeded
        error = null as any
      }
    }

    if (error || !user) {
      console.log('[API] User not found:', error)
      return NextResponse.json(
        { success: false, error: 'Invalid credentials' },
        { status: 401 }
      )
    }

    console.log('[API] User found:', { 
      id: user.id, 
      username: user.username || user.email 
    })

    // Verify password using bcrypt (server-side)
    const passwordValid = await bcrypt.compare(password, user.password_hash)

    console.log('[API] Password verification:', passwordValid)

    if (!passwordValid) {
      return NextResponse.json(
        { success: false, error: 'Invalid credentials' },
        { status: 401 }
      )
    }

    // Update last login
    await supabaseServer
      .from(table)
      .update({ last_login: new Date().toISOString() })
      .eq('id', user.id)

    // Log activity
    await supabaseServer
      .from('activity_logs')
      .insert({
        actor_type: userType,
        actor_id: user.id,
        actor_username: user.username || user.email,
        action: 'login',
        details: `${userType} logged in successfully`,
        category: 'system',
        status: 'success',
        timestamp: new Date().toISOString()
      })

    const employeeRole = userType === 'employee' ? (user.role || 'staff') : undefined
    const resolvedRole = userType === 'employee'
      ? (employeeRole === 'cashier' ? 'cashier' : 'employee')
      : userType

    // Return user data (without password hash)
    const userData = {
      id: user.id,
      username: user.username || undefined,
      email: user.email,
      name: user.name,
      status: user.status,
      created_at: user.created_at,
      last_login: user.last_login,
      employeeRole
    }

    console.log('[API] ✅ Login successful')

    return NextResponse.json({
      success: true,
      user: userData,
      role: resolvedRole
    })

  } catch (error: any) {
    console.error('[API] Login error:', error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }
}
