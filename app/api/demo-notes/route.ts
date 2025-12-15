import { NextRequest, NextResponse } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const { data, error } = await supabaseServer
      .from('demo_notes')
      .select('*')
      .order('created_at', { ascending: false })

    if (error) {
      console.error('[Demo Notes API] GET error:', error)
      return NextResponse.json(
        { success: false, error: 'Failed to load notes' },
        { status: 500 }
      )
    }

    return NextResponse.json({
      success: true,
      data: data || [],
    })
  } catch (error) {
    console.error('[Demo Notes API] GET unexpected error:', error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))

    const rawTitle = (body as any).title
    const rawContent = (body as any).content

    const title = typeof rawTitle === 'string' ? rawTitle.trim() : ''
    const content = typeof rawContent === 'string' ? rawContent : null

    if (!title) {
      return NextResponse.json(
        { success: false, error: 'Title is required' },
        { status: 400 }
      )
    }

    const { data, error } = await supabaseServer
      .from('demo_notes')
      .insert({ title, content })
      .select('*')
      .single()

    if (error || !data) {
      console.error('[Demo Notes API] POST error:', error)
      return NextResponse.json(
        { success: false, error: 'Failed to create note' },
        { status: 500 }
      )
    }

    return NextResponse.json(
      { success: true, data },
      { status: 201 }
    )
  } catch (error) {
    console.error('[Demo Notes API] POST unexpected error:', error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }
}
