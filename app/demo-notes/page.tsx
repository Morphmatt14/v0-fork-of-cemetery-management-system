'use client'

import { useEffect, useState, FormEvent } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

type DemoNote = {
  id: string
  title: string
  content: string | null
  created_at: string
  updated_at: string | null
}

export default function DemoNotesPage() {
  const [notes, setNotes] = useState<DemoNote[]>([])
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isLoading, setIsLoading] = useState(false)

  const loadNotes = async () => {
    try {
      setIsLoading(true)
      const response = await fetch('/api/demo-notes')
      const payload = await response.json().catch(() => ({}))
      if (response.ok && payload?.success) {
        setNotes(payload.data || [])
      } else {
        console.error('Failed to load notes', payload?.error)
      }
    } catch (error) {
      console.error('Failed to load notes', error)
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    loadNotes()
  }, [])

  const resetForm = () => {
    setTitle('')
    setContent('')
    setEditingId(null)
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const trimmedTitle = title.trim()
    const trimmedContent = content.trim()

    if (!trimmedTitle) return

    try {
      setIsSubmitting(true)

      const payload = { title: trimmedTitle, content: trimmedContent || null }

      let response: Response
      if (editingId) {
        response = await fetch(`/api/demo-notes/${editingId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
      } else {
        response = await fetch('/api/demo-notes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
      }

      const data = await response.json().catch(() => ({}))
      if (!response.ok || data?.success === false) {
        console.error('Save failed', data?.error)
        return
      }

      await loadNotes()
      resetForm()
    } catch (error) {
      console.error('Save failed', error)
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleEdit = (note: DemoNote) => {
    setEditingId(note.id)
    setTitle(note.title)
    setContent(note.content || '')
  }

  const handleDelete = async (id: string) => {
    const confirmed = typeof window !== 'undefined' ? window.confirm('Delete this note?') : true
    if (!confirmed) return

    try {
      const response = await fetch(`/api/demo-notes/${id}`, {
        method: 'DELETE',
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok || data?.success === false) {
        console.error('Delete failed', data?.error)
        return
      }
      await loadNotes()
      if (editingId === id) {
        resetForm()
      }
    } catch (error) {
      console.error('Delete failed', error)
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center py-10 px-4">
      <div className="w-full max-w-3xl space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-xl">
              Demo Notes CRUD
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={handleSubmit}>
              <Input
                placeholder="Title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
              <Textarea
                placeholder="Content (optional)"
                value={content}
                onChange={(event) => setContent(event.target.value)}
                rows={4}
              />
              <div className="flex gap-2">
                <Button type="submit" disabled={isSubmitting || !title.trim()}>
                  {editingId ? 'Update note' : 'Add note'}
                </Button>
                {editingId && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={resetForm}
                    disabled={isSubmitting}
                  >
                    Cancel
                  </Button>
                )}
              </div>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-lg">
              Saved notes
            </CardTitle>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <p className="text-sm text-gray-500">Loading...</p>
            ) : notes.length === 0 ? (
              <p className="text-sm text-gray-500">No notes yet.</p>
            ) : (
              <div className="space-y-3">
                {notes.map((note) => (
                  <div
                    key={note.id}
                    className="flex items-start justify-between gap-4 border rounded-md p-3 bg-white"
                  >
                    <div>
                      <p className="font-medium">{note.title}</p>
                      {note.content && (
                        <p className="text-sm text-gray-600 mt-1 whitespace-pre-line">
                          {note.content}
                        </p>
                      )}
                    </div>
                    <div className="flex gap-2 shrink-0">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleEdit(note)}
                      >
                        Edit
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleDelete(note.id)}
                      >
                        Delete
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
